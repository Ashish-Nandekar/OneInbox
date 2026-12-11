import { destroyTelegramClient } from './destroyTelegramClient';
import { TelegramClient } from 'telegram';
import { CustomFile } from 'telegram/client/uploads';
import { StringSession } from 'telegram/sessions';
import { Api } from 'telegram/tl';
import { Provider, ConnectedAccount, MessageStatus } from '@prisma/client';
import { MessagingProvider } from '../MessagingProvider';
import {
  UnifiedMessage,
  UnifiedConversation,
  OutgoingMessage,
  ConnectedAccountResult,
  SyncResult,
  SendMessageResult,
  OutgoingAttachment,
} from '../../types';
import { decrypt, encrypt } from '../../utils/crypto';
import { prisma } from '../../utils/db';
import { config } from '../../config/env';

interface TelegramCredentials {
  phoneNumber: string;
  sessionString: string;
}

interface TelegramAuthState {
  phoneNumber: string;
  phoneCodeHash?: string;
  tempSessionString?: string;
}

async function sendTelegramMessage(
  client: TelegramClient,
  peer: Parameters<TelegramClient['sendMessage']>[0],
  content: string,
  attachments: OutgoingAttachment[] = []
) {
  if (attachments.length === 0) {
    return client.sendMessage(peer, { message: content });
  }
  let lastSent: Awaited<ReturnType<TelegramClient['sendFile']>> | undefined;
  for (const [index, attachment] of attachments.entries()) {
    const filename = attachment.filename.replace(/[\\/\r\n]/g, '_');
    const mimeType = /^[\w.+-]+\/[\w.+-]+$/.test(attachment.mimeType) ? attachment.mimeType : 'application/octet-stream';
    lastSent = await client.sendFile(peer, {
      file: new CustomFile(filename, attachment.size, '', attachment.buffer),
      caption: index === 0 ? content : undefined,
      forceDocument: !mimeType.startsWith('image/'),
    });
  }
  return lastSent!;
}

// In-memory storage for pending auth sessions
const pendingAuthSessions = new Map<string, TelegramAuthState>();

export class TelegramProvider implements MessagingProvider {
  readonly providerType = Provider.telegram;

  private getClient(sessionString: string = ''): TelegramClient {
    const session = new StringSession(sessionString);
    return new TelegramClient(
      session,
      config.telegram.apiId,
      config.telegram.apiHash,
      {
        connectionRetries: 5,
      }
    );
  }

  /**
   * Step 1: Initiate phone number authentication
   */
  async initiatePhoneAuth(phoneNumber: string): Promise<{ phoneCodeHash: string; tempSessionId: string }> {
    const client = this.getClient();

    try {
      await client.connect();

      const result = await client.sendCode(
        {
          apiId: config.telegram.apiId,
          apiHash: config.telegram.apiHash,
        },
        phoneNumber
      );

      const tempSessionId = `temp_${Date.now()}_${Math.random().toString(36).substring(7)}`;
      const sessionString = client.session.save() as unknown as string;

      // Store the pending auth session
      pendingAuthSessions.set(tempSessionId, {
        phoneNumber,
        phoneCodeHash: result.phoneCodeHash,
        tempSessionString: sessionString,
      });

      return {
        phoneCodeHash: result.phoneCodeHash,
        tempSessionId,
      };
    } catch (error: any) {
      console.error('Telegram phone auth initiation failed:', error);
      throw new Error(`Failed to send verification code: ${error.message}`);
    } finally {
      if (client) await destroyTelegramClient(client);
    }
  }

  /**
   * Step 2: Verify the code and complete authentication
   */
  async verifyCode(
    tempSessionId: string,
    code: string
  ): Promise<ConnectedAccountResult> {
    const authState = pendingAuthSessions.get(tempSessionId);

    if (!authState) {
      throw new Error('Invalid or expired session. Please restart authentication.');
    }

    const client = this.getClient(authState.tempSessionString);

    try {
      await client.connect();

      // Sign in with the code
      const result = await client.invoke(
        new Api.auth.SignIn({
          phoneNumber: authState.phoneNumber,
          phoneCodeHash: authState.phoneCodeHash!,
          phoneCode: code,
        })
      );

      // Get user info
      const me = await client.getMe();
      
      if (!me || !('id' in me)) {
        throw new Error('Failed to get user information');
      }

      const userId = me.id.toString();
      const displayName = 'firstName' in me && me.firstName
        ? `${me.firstName}${('lastName' in me && me.lastName) ? ' ' + me.lastName : ''}`
        : authState.phoneNumber;

      // Save the session
      const sessionString = client.session.save() as unknown as string;

      // Clean up pending session
      pendingAuthSessions.delete(tempSessionId);

      const credentials: TelegramCredentials = {
        phoneNumber: authState.phoneNumber,
        sessionString,
      };

      return {
        displayName,
        externalAccountId: userId,
        encryptedCredential: encrypt(JSON.stringify(credentials)),
        sessionString,
        phoneNumber: authState.phoneNumber,
      };
    } catch (error: any) {
      console.error('Telegram code verification failed:', error);
      
      if (error.errorMessage === 'PHONE_CODE_INVALID') {
        throw new Error('Invalid verification code. Please try again.');
      } else if (error.errorMessage === 'PHONE_CODE_EXPIRED') {
        pendingAuthSessions.delete(tempSessionId);
        throw new Error('Verification code expired. Please restart authentication.');
      } else if (error.errorMessage === 'SESSION_PASSWORD_NEEDED') {
        throw new Error('Two-factor authentication is enabled. This is not yet supported.');
      }
      
      throw new Error(`Verification failed: ${error.message}`);
    } finally {
      if (client) await destroyTelegramClient(client);
    }
  }

  async connectAccount(config: unknown): Promise<ConnectedAccountResult> {
    throw new Error('Telegram bot-token connections are no longer supported. Connect a personal Telegram account with your phone number in Settings.');
  }

  async disconnectAccount(account: ConnectedAccount): Promise<void> {
    let client: TelegramClient | undefined;
    try {
      const credentials = JSON.parse(decrypt(account.encryptedCredential)) as TelegramCredentials;
      client = this.getClient(credentials.sessionString);
      
      await client.connect();
      
      // Log out from Telegram
      await client.invoke(new Api.auth.LogOut());
      
      console.log(`Disconnected Telegram account: ${account.displayName}`);
    } catch (error) {
      console.error('Error disconnecting Telegram account:', error);
      // Continue with disconnection even if logout fails
    } finally {
      if (client) await destroyTelegramClient(client);
    }
  }

  async sync(account: ConnectedAccount, userId: string): Promise<SyncResult> {
    const credentials = JSON.parse(decrypt(account.encryptedCredential)) as TelegramCredentials;
    const client = this.getClient(credentials.sessionString);

    try {
      await client.connect();

      let conversationsCreated = 0;
      let conversationsUpdated = 0;
      let messagesCreated = 0;

      // Get all dialogs (conversations)
      const dialogs = await client.getDialogs({ limit: 100 });

      for (const dialog of dialogs) {
        if (!dialog.isUser && !dialog.isGroup && !dialog.isChannel) {
          continue; // Skip non-conversation entities
        }

        const peer = dialog.entity;
        const externalConversationId = dialog.id!.toString();
        
        let title = dialog.title || 'Unknown';
        let avatarUrl: string | null = null;

        // Get conversation details
        const existing = await prisma.conversation.findFirst({
          where: {
            userId,
            connectedAccountId: account.id,
            externalConversationId,
          },
        });

        const lastMessage = dialog.message;
        const lastMessagePreview = lastMessage?.message?.substring(0, 100) || '';
        const lastActivityAt = lastMessage?.date ? new Date(lastMessage.date * 1000) : new Date();

        if (existing) {
          await prisma.conversation.update({
            where: { id: existing.id },
            data: {
              title,
              lastMessagePreview,
              lastActivityAt,
              unreadCount: dialog.unreadCount || 0,
            },
          });
          conversationsUpdated++;
        } else {
          await prisma.conversation.create({
            data: {
              userId,
              connectedAccountId: account.id,
              externalConversationId,
              title,
              avatarUrl,
              lastMessagePreview,
              lastActivityAt,
              unreadCount: dialog.unreadCount || 0,
            },
          });
          conversationsCreated++;
        }

        // Fetch recent messages (last 20)
        const messages = await client.getMessages(peer, { limit: 20 });

        for (const msg of messages) {
          if (!msg.message || !msg.id) continue;

          const conversation = await prisma.conversation.findFirst({
            where: {
              userId,
              connectedAccountId: account.id,
              externalConversationId,
            },
          });

          if (!conversation) continue;

          const sender = await msg.getSender();
          const senderId = msg.senderId?.toString() || 'unknown';
          const senderName = sender && 'firstName' in sender
            ? `${sender.firstName || ''}${sender.lastName ? ' ' + sender.lastName : ''}`
            : 'Unknown';

          const me = await client.getMe();
          const isOutgoing = senderId === me.id.toString();

          try {
            await prisma.message.upsert({
              where: {
                conversationId_providerMessageId: {
                  conversationId: conversation.id,
                  providerMessageId: msg.id.toString(),
                },
              },
              update: {},
              create: {
                conversationId: conversation.id,
                providerMessageId: msg.id.toString(),
                senderExternalId: senderId,
                senderName,
                senderUsername: sender && 'username' in sender ? sender.username : undefined,
                content: msg.message || '(Media)',
                type: 'text',
                direction: isOutgoing ? 'outgoing' : 'incoming',
                status: 'sent',
                timestamp: new Date(msg.date * 1000),
                metadata: {},
              },
            });
            messagesCreated++;
          } catch (error) {
            // Message already exists, skip
          }
        }
      }

      return {
        conversationsCreated,
        conversationsUpdated,
        messagesCreated,
      };
    } catch (error: any) {
      console.error('Telegram sync error:', error);
      throw new Error(`Sync failed: ${error.message}`);
    } finally {
      if (client) await destroyTelegramClient(client);
    }
  }

  async getConversations(account: ConnectedAccount, userId: string): Promise<UnifiedConversation[]> {
    const conversations = await prisma.conversation.findMany({
      where: {
        userId,
        connectedAccountId: account.id,
      },
      orderBy: {
        lastActivityAt: 'desc',
      },
    });

    return conversations.map(conv => ({
      id: conv.id,
      provider: Provider.telegram,
      connectedAccountId: conv.connectedAccountId,
      externalConversationId: conv.externalConversationId,
      title: conv.title,
      avatarUrl: conv.avatarUrl || undefined,
      lastMessagePreview: conv.lastMessagePreview || undefined,
      lastActivityAt: conv.lastActivityAt,
      unreadCount: conv.unreadCount,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
    }));
  }

  async getMessages(
    account: ConnectedAccount,
    externalConversationId: string,
    userId: string
  ): Promise<UnifiedMessage[]> {
    const conversation = await prisma.conversation.findFirst({
      where: {
        userId,
        connectedAccountId: account.id,
        externalConversationId,
      },
      include: {
        messages: {
          orderBy: {
            timestamp: 'asc',
          },
        },
      },
    });

    if (!conversation) {
      return [];
    }

    return conversation.messages.map(msg => ({
      id: msg.id,
      conversationId: msg.conversationId,
      providerMessageId: msg.providerMessageId,
      platform: Provider.telegram,
      sender: {
        id: msg.senderExternalId,
        name: msg.senderName,
        address: msg.senderAddress || undefined,
        username: msg.senderUsername || undefined,
        avatarUrl: msg.senderAvatarUrl || undefined,
      },
      content: msg.content,
      type: msg.type,
      direction: msg.direction,
      status: msg.status,
      timestamp: msg.timestamp,
      metadata: msg.metadata as Record<string, unknown> | undefined,
    }));
  }

  async sendMessage(
    account: ConnectedAccount,
    conversation: UnifiedConversation,
    message: OutgoingMessage,
    userId: string
  ): Promise<SendMessageResult> {
    const credentials = JSON.parse(decrypt(account.encryptedCredential)) as TelegramCredentials;
    const client = this.getClient(credentials.sessionString);

    try {
      await client.connect();

      const peer = await client.getEntity(conversation.externalConversationId);
      const result = await sendTelegramMessage(client, peer, message.content, message.attachments);

      return {
        providerMessageId: result.id.toString(),
        timestamp: new Date(result.date * 1000),
        status: MessageStatus.sent,
      };
    } catch (error: any) {
      console.error('Error sending Telegram message:', error);
      throw new Error(`Failed to send message: ${error.message}`);
    } finally {
      if (client) await destroyTelegramClient(client);
    }
  }

  async validateCredentials(credentials: string): Promise<boolean> {
    let client: TelegramClient | undefined;
    try {
      const creds = JSON.parse(decrypt(credentials)) as TelegramCredentials;
      client = this.getClient(creds.sessionString);
      
      await client.connect();
      const me = await client.getMe();
      return !!me;
    } catch (error) {
      return false;
    } finally {
      if (client) await destroyTelegramClient(client);
    }
  }

  async sendNewMessage(
    account: ConnectedAccount,
    message: { chatId: string; content: string; attachments?: OutgoingAttachment[] },
    userId: string
  ): Promise<{
    messageId: string;
    conversationId: string;
    timestamp: Date;
  }> {
    const credentials = JSON.parse(decrypt(account.encryptedCredential)) as TelegramCredentials;
    const client = this.getClient(credentials.sessionString);

    try {
      await client.connect();

      const peer = await client.getEntity(message.chatId);
      const result = await sendTelegramMessage(client, peer, message.content, message.attachments);

      const timestamp = new Date(result.date * 1000);

      // Get dialog info
      const dialog = await client.getDialogs({ limit: 100 });
      const targetDialog = dialog.find(d => d.id?.toString() === message.chatId);

      const conversationTitle = targetDialog?.title || 'Telegram Chat';

      // Create or update conversation
      const conversation = await prisma.conversation.upsert({
        where: {
          userId_connectedAccountId_externalConversationId: {
            userId,
            connectedAccountId: account.id,
            externalConversationId: message.chatId,
          },
        },
        create: {
          userId,
          connectedAccountId: account.id,
          externalConversationId: message.chatId,
          title: conversationTitle,
          lastMessagePreview: (message.content || (message.attachments || []).map((file) => file.filename).join(', ')).substring(0, 100),
          lastActivityAt: timestamp,
        },
        update: {
          lastMessagePreview: (message.content || (message.attachments || []).map((file) => file.filename).join(', ')).substring(0, 100),
          lastActivityAt: timestamp,
        },
      });

      const me = await client.getMe();
      const senderId = me.id.toString();
      const senderName = 'firstName' in me
        ? `${me.firstName || ''}${('lastName' in me && me.lastName) ? ' ' + me.lastName : ''}`
        : credentials.phoneNumber;

      // Create message record
      await prisma.message.create({
        data: {
          conversationId: conversation.id,
          providerMessageId: result.id.toString(),
          senderExternalId: senderId,
          senderName,
          content: message.content || '(Attachment)',
          type: 'text',
          direction: 'outgoing',
          status: 'sent',
          timestamp,
          metadata: {
            attachments: (message.attachments || []).map(({ filename, mimeType, size }) => ({ filename, mimeType, size })),
          },
        },
      });

      // Emit via Socket.IO
      try {
        const { io } = require('../../app');
        io.to(`user:${userId}`).emit('conversation:updated', {
          conversationId: conversation.id,
        });
      } catch (error) {
        console.error('Failed to emit socket event:', error);
      }

      return {
        messageId: result.id.toString(),
        conversationId: conversation.id,
        timestamp,
      };
    } catch (error: any) {
      console.error('Error sending new Telegram message:', error);
      throw new Error(`Failed to send message: ${error.message}`);
    } finally {
      if (client) await destroyTelegramClient(client);
    }
  }
}
