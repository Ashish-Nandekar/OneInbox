import { GmailQuotaError } from '../providers/gmail/quota';
import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { google } from 'googleapis';
import { z } from 'zod';
import { config } from '../config/env';
import { providerManager } from '../providers/ProviderManager';
import { prisma } from '../utils/db';
import { encrypt } from '../utils/crypto';
import { Provider } from '@prisma/client';
import { gmailSyncManager } from '../sync/GmailSyncManager';
import { telegramPollingManager } from '../sync/TelegramPollingManager';

const telegramConnectSchema = z.object({
  botToken: z.string().min(1, 'Bot token is required'),
});

const telegramPhoneSchema = z.object({
  phoneNumber: z.string().min(1, 'Phone number is required'),
});

const telegramVerifySchema = z.object({
  tempSessionId: z.string().min(1, 'Session ID is required'),
  code: z.string().min(1, 'Verification code is required'),
});

export class IntegrationsController {
  // Gmail OAuth - Start flow
  async gmailAuth(req: Request, res: Response) {
    try {
      const oauth2Client = new google.auth.OAuth2(
        config.google.clientId,
        config.google.clientSecret,
        config.google.redirectUri
      );

      const state = jwt.sign(
        { userId: req.user!.id, purpose: 'gmail_oauth' },
        config.jwt.secret,
        { expiresIn: '10m', audience: 'oneinbox-gmail-oauth' }
      );

      const authUrl = oauth2Client.generateAuthUrl({
        access_type: 'offline',
        scope: [
          'https://www.googleapis.com/auth/gmail.readonly',
          'https://www.googleapis.com/auth/gmail.send',
          'https://www.googleapis.com/auth/gmail.modify',
        ],
        state,
        prompt: 'consent', // Force to get refresh token
      });

      res.json({
        success: true,
        data: { authUrl },
      });
    } catch (error) {
      console.error('Gmail auth error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'GMAIL_AUTH_FAILED',
          message: 'Failed to generate Gmail authorization URL',
        },
      });
    }
  }

  // Gmail OAuth - Callback
  async gmailCallback(req: Request, res: Response) {
    try {
      const { code, state, error } = req.query;

      if (error) {
        return res.redirect(`${config.urls.client}/app?error=gmail_auth_failed`);
      }

      if (!code || !state) {
        return res.redirect(`${config.urls.client}/app?error=missing_params`);
      }

      // Validate the short-lived signed state before using its user identity.
      const stateData = jwt.verify(state as string, config.jwt.secret, {
        audience: 'oneinbox-gmail-oauth',
      }) as jwt.JwtPayload & { userId?: string; purpose?: string };
      if (stateData.purpose !== 'gmail_oauth' || typeof stateData.userId !== 'string') {
        throw new Error('Invalid Gmail OAuth state');
      }
      const userId = stateData.userId;

      // Get Gmail provider
      const gmailProvider = providerManager.getProvider(Provider.gmail);

      // Connect account
      const accountResult = await gmailProvider.connectAccount(code as string);

      // Encrypt credentials
      const encryptedCredential = encrypt(accountResult.encryptedCredential);

      // Save to database
      const account = await prisma.connectedAccount.create({
        data: {
          userId,
          provider: Provider.gmail,
          displayName: accountResult.displayName,
          externalAccountId: accountResult.externalAccountId,
          encryptedCredential,
          status: 'connected',
        },
      });

      // Start Gmail sync
      await gmailSyncManager.startSync(account.id, userId);

      res.redirect(`${config.urls.client}/app?success=gmail_connected`);
    } catch (error) {
      console.error('Gmail callback error:', error);
      res.redirect(`${config.urls.client}/app?error=gmail_connection_failed`);
    }
  }

  // Telegram - Initiate phone authentication (Step 1)
  async telegramInitiateAuth(req: Request, res: Response) {
    try {
      const { phoneNumber } = telegramPhoneSchema.parse(req.body);
      const userId = req.user!.id;

      // Get Telegram provider
      const telegramProvider = providerManager.getProvider(Provider.telegram);

      // Check if provider supports phone auth
      if (!telegramProvider.initiatePhoneAuth) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'METHOD_NOT_SUPPORTED',
            message: 'This provider does not support phone authentication',
          },
        });
      }

      // Initiate phone authentication
      const result = await telegramProvider.initiatePhoneAuth(phoneNumber);

      res.status(200).json({
        success: true,
        data: {
          phoneCodeHash: result.phoneCodeHash,
          tempSessionId: result.tempSessionId,
          message: 'Verification code sent to your Telegram app',
        },
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: error.errors[0].message,
          },
        });
      }

      console.error('Telegram initiate auth error:', error);
      res.status(400).json({
        success: false,
        error: {
          code: 'TELEGRAM_AUTH_FAILED',
          message: error instanceof Error ? error.message : 'Failed to send verification code',
        },
      });
    }
  }

  // Telegram - Verify code and complete authentication (Step 2)
  async telegramVerifyCode(req: Request, res: Response) {
    try {
      const { tempSessionId, code } = telegramVerifySchema.parse(req.body);
      const userId = req.user!.id;

      // Get Telegram provider
      const telegramProvider = providerManager.getProvider(Provider.telegram);

      // Check if provider supports code verification
      if (!telegramProvider.verifyCode) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'METHOD_NOT_SUPPORTED',
            message: 'This provider does not support code verification',
          },
        });
      }

      // Verify code and get account info
      const accountResult = await telegramProvider.verifyCode(tempSessionId, code);

      // Check if account already exists
      const existingAccount = await prisma.connectedAccount.findFirst({
        where: {
          userId,
          provider: Provider.telegram,
          externalAccountId: accountResult.externalAccountId,
        },
      });

      if (existingAccount) {
        // Update existing account
        await prisma.connectedAccount.update({
          where: { id: existingAccount.id },
          data: {
            encryptedCredential: accountResult.encryptedCredential,
            phoneNumber: accountResult.phoneNumber,
            status: 'connected',
          },
        });

        // Start sync
        await telegramPollingManager.startPolling(existingAccount.id, userId);

        return res.status(200).json({
          success: true,
          data: {
            id: existingAccount.id,
            provider: existingAccount.provider,
            displayName: existingAccount.displayName,
            status: 'connected',
          },
        });
      }

      // Create new account
      const account = await prisma.connectedAccount.create({
        data: {
          userId,
          provider: Provider.telegram,
          displayName: accountResult.displayName,
          externalAccountId: accountResult.externalAccountId,
          encryptedCredential: accountResult.encryptedCredential,
          phoneNumber: accountResult.phoneNumber,
          status: 'connected',
        },
      });

      // Start Telegram sync
      await telegramPollingManager.startPolling(account.id, userId);

      res.status(201).json({
        success: true,
        data: {
          id: account.id,
          provider: account.provider,
          displayName: account.displayName,
          status: account.status,
        },
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: error.errors[0].message,
          },
        });
      }

      console.error('Telegram verify code error:', error);
      res.status(400).json({
        success: false,
        error: {
          code: 'TELEGRAM_VERIFICATION_FAILED',
          message: error instanceof Error ? error.message : 'Failed to verify code',
        },
      });
    }
  }

  // Telegram - Connect bot (Legacy - kept for backward compatibility)
  async telegramConnect(req: Request, res: Response) {
    try {
      const { botToken } = telegramConnectSchema.parse(req.body);
      const userId = req.user!.id;

      // Get Telegram provider
      const telegramProvider = providerManager.getProvider(Provider.telegram);

      // Connect account (validates bot token)
      const accountResult = await telegramProvider.connectAccount({ botToken });

      // Encrypt credentials
      const encryptedCredential = encrypt(accountResult.encryptedCredential);

      // Save to database
      const account = await prisma.connectedAccount.create({
        data: {
          userId,
          provider: Provider.telegram,
          displayName: accountResult.displayName,
          externalAccountId: accountResult.externalAccountId,
          encryptedCredential,
          status: 'connected',
        },
      });

      // Start Telegram polling
      await telegramPollingManager.startPolling(account.id, userId);

      res.status(201).json({
        success: true,
        data: {
          id: account.id,
          provider: account.provider,
          displayName: account.displayName,
          status: account.status,
        },
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: error.errors[0].message,
          },
        });
      }

      console.error('Telegram connect error:', error);
      res.status(400).json({
        success: false,
        error: {
          code: 'TELEGRAM_CONNECTION_FAILED',
          message: error instanceof Error ? error.message : 'Failed to connect Telegram bot',
        },
      });
    }
  }

  // Get all connected accounts
  async getAccounts(req: Request, res: Response) {
    try {
      const userId = req.user!.id;

      const accounts = await prisma.connectedAccount.findMany({
        where: { userId },
        select: {
          id: true,
          provider: true,
          displayName: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: {
          createdAt: 'desc',
        },
      });

      res.json({
        success: true,
        data: accounts,
      });
    } catch (error) {
      console.error('Get accounts error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'FETCH_FAILED',
          message: 'Failed to fetch accounts',
        },
      });
    }
  }

  // Disconnect account
  async disconnectAccount(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const userId = req.user!.id;

      const account = await prisma.connectedAccount.findFirst({
        where: {
          id,
          userId,
        },
      });

      if (!account) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'ACCOUNT_NOT_FOUND',
            message: 'Account not found',
          },
        });
      }

      console.log(`🗑️ Disconnecting ${account.provider} account: ${account.displayName}`);

      // Stop sync/polling
      if (account.provider === Provider.gmail) {
        gmailSyncManager.stopSync(account.id);
      } else if (account.provider === Provider.telegram) {
        telegramPollingManager.stopPolling(account.id);
      }

      // Get provider and disconnect
      const provider = providerManager.getProvider(account.provider);
      await provider.disconnectAccount(account);

      // Delete all conversations and messages for this account
      await prisma.message.deleteMany({
        where: {
          conversation: {
            connectedAccountId: id,
          },
        },
      });

      await prisma.conversation.deleteMany({
        where: {
          connectedAccountId: id,
        },
      });

      // Delete the connected account
      await prisma.connectedAccount.delete({
        where: { id },
      });

      console.log(`✅ ${account.provider} account disconnected and deleted`);

      res.json({
        success: true,
        message: 'Account disconnected successfully',
      });
    } catch (error) {
      console.error('❌ Disconnect account error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'DISCONNECT_FAILED',
          message: 'Failed to disconnect account',
        },
      });
    }
  }

  // Manual sync for Gmail
  async syncGmail(req: Request, res: Response) {
    try {
      const { accountId } = req.params;
      const userId = req.user!.id;

      const account = await prisma.connectedAccount.findFirst({
        where: {
          id: accountId,
          userId,
          provider: Provider.gmail,
        },
      });

      if (!account) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'ACCOUNT_NOT_FOUND',
            message: 'Gmail account not found',
          },
        });
      }

      await gmailSyncManager.triggerManualSync(accountId, userId);

      res.json({
        success: true,
        message: 'Gmail sync triggered',
      });
    } catch (error) {
      if (error instanceof GmailQuotaError) {
        res.setHeader('Retry-After', Math.ceil(error.retryMs / 1000));
        return res.status(429).json({
          success: false,
          error: { code: 'GMAIL_RATE_LIMIT', message: error.message },
        });
      }
      console.error('Gmail sync error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'SYNC_FAILED',
          message: 'Failed to sync Gmail account',
        },
      });
    }
  }
}

export const integrationsController = new IntegrationsController();
