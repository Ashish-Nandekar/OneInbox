import { destroyTelegramClient } from '../providers/telegram/destroyTelegramClient';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { NewMessage, NewMessageEvent } from 'telegram/events';
import { Provider } from '@prisma/client';
import { prisma } from '../utils/db';
import { decrypt } from '../utils/crypto';
import { lockManager } from '../utils/lock';
import { config } from '../config/env';
import { io } from '../app';
import { Api } from 'telegram/tl';

interface TelegramCredentials {
  phoneNumber: string;
  sessionString: string;
}

interface SyncInstance {
  accountId: string;
  userId: string;
  client: TelegramClient;
  connected: boolean;
}

export class TelegramPollingManager {
  private syncInstances: Map<string, SyncInstance> = new Map();

  private getClient(sessionString: string): TelegramClient {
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

  async startPolling(accountId: string, userId: string) {
    // Don't start if already syncing
    if (this.syncInstances.has(accountId)) {
      console.log(`Already syncing for account ${accountId}`);
      return;
    }

    const account = await prisma.connectedAccount.findUnique({
      where: { id: accountId },
    });

    if (!account || account.provider !== Provider.telegram) {
      throw new Error('Invalid Telegram account');
    }

    const credentials = JSON.parse(decrypt(account.encryptedCredential)) as TelegramCredentials;
    if (this.syncInstances.has(accountId)) return;
    const client = this.getClient(credentials.sessionString);

    try {
      await client.connect();
      if (this.syncInstances.has(accountId)) {
        await destroyTelegramClient(client);
        return;
      }

      const instance: SyncInstance = {
        accountId,
        userId,
        client,
        connected: true,
      };

      // Set up event handler for new messages
      client.addEventHandler(
        async (event: NewMessageEvent) => {
          await this.handleNewMessage(event, instance);
        },
        new NewMessage({})
      );

      this.syncInstances.set(accountId, instance);

      // Create or update sync state
      await prisma.syncState.upsert({
        where: { connectedAccountId: accountId },
        create: {
          connectedAccountId: accountId,
          status: 'idle',
          lastSyncedAt: new Date(),
        },
        update: {
          status: 'idle',
          lastSyncedAt: new Date(),
          errorMessage: null,
        },
      });

      console.log(`✅ Started Telegram MTProto sync for account ${accountId}`);

      // Perform initial sync to fetch recent messages
      await this.performInitialSync(instance);
    } catch (error) {
      if (this.syncInstances.get(accountId)?.client === client) this.syncInstances.delete(accountId);
      await destroyTelegramClient(client);
      console.error(`Failed to start Telegram sync for account ${accountId}:`, error);
      
      await prisma.syncState.upsert({
        where: { connectedAccountId: accountId },
        create: {
          connectedAccountId: accountId,
          status: 'error',
          errorMessage: error instanceof Error ? error.message : 'Unknown error',
        },
        update: {
          status: 'error',
          errorMessage: error instanceof Error ? error.message : 'Unknown error',
        },
      });

      throw error;
    }
  }

  async stopPolling(accountId: string) {
    const instance = this.syncInstances.get(accountId);

    if (instance) {
      this.syncInstances.delete(accountId);
      instance.connected = false;
      await destroyTelegramClient(instance.client);
      console.log(`Stopped Telegram sync for account ${accountId}`);
    }
  }

  stopAll() {
    for (const [accountId] of this.syncInstances) {
      this.stopPolling(accountId);
    }
  }

  private async handleNewMessage(event: NewMessageEvent, instance: SyncInstance) {
    const lockKey = `telegram-message-${instance.accountId}`;

    if (lockManager.isLocked(lockKey)) {
      return;
    }

    const release = await lockManager.acquire(lockKey);

    try {
      const message = event.message;
      
      if (!message || !message.message) {
        return;
      }

      const { accountId, userId, client } = instance;

      // Get chat/peer info
      const chat = await message.getChat();
      const sender = await message.getSender();

      if (!chat || !sender) {
        return;
      }

      const chatId = message.chatId?.toString() || message.peerId?.toString() || 'unknown';
      
      // Determine conversation title
      let conversationTitle = 'Unknown';
      if ('title' in chat && chat.title) {
        conversationTitle = chat.title;
      } else if ('firstName' in chat) {
        conversationTitle = `${chat.firstName || ''}${chat.lastName ? ' ' + chat.lastName : ''}`;
      } else if ('firstName' in sender) {
        conversationTitle = `${sender.firstName || ''}${sender.lastName ? ' ' + sender.lastName : ''}`;
      }

      // Get or create conversation
      const conversation = await prisma.conversation.upsert({
        where: {
          userId_connectedAccountId_externalConversationId: {
            userId,
            connectedAccountId: accountId,
            externalConversationId: chatId,
          },
        },
        create: {
          userId,
          connectedAccountId: accountId,
          externalConversationId: chatId,
          title: conversationTitle,
          lastMessagePreview: message.message.substring(0, 100),
          lastActivityAt: new Date(message.date * 1000),
          unreadCount: 1,
        },
        update: {
          lastMessagePreview: message.message.substring(0, 100),
          lastActivityAt: new Date(message.date * 1000),
          unreadCount: { increment: 1 },
        },
      });

      // Get sender info
      const senderId = message.senderId?.toString() || 'unknown';
      const senderName = 'firstName' in sender
        ? `${sender.firstName || ''}${sender.lastName ? ' ' + sender.lastName : ''}`
        : 'Unknown';
      const senderUsername = 'username' in sender ? sender.username : undefined;

      // Check if message is outgoing
      const me = await client.getMe();
      const isOutgoing = senderId === me.id.toString();

      // Create message record (avoid duplicates)
      await prisma.message.upsert({
        where: {
          conversationId_providerMessageId: {
            conversationId: conversation.id,
            providerMessageId: message.id.toString(),
          },
        },
        update: {},
        create: {
          conversationId: conversation.id,
          providerMessageId: message.id.toString(),
          senderExternalId: senderId,
          senderName,
          senderUsername,
          content: message.message || '(Media)',
          type: 'text',
          direction: isOutgoing ? 'outgoing' : 'incoming',
          status: 'sent',
          timestamp: new Date(message.date * 1000),
          metadata: {},
        },
      });

      // Update sync state
      await prisma.syncState.update({
        where: { connectedAccountId: accountId },
        data: {
          lastSyncedAt: new Date(),
          status: 'idle',
        },
      });

      // Emit real-time update via Socket.IO
      io.to(`user:${userId}`).emit('message:new', {
        accountId,
        provider: 'telegram',
        conversationId: conversation.id,
      });

      io.to(`user:${userId}`).emit('conversation:updated', {
        conversationId: conversation.id,
      });

    } catch (error) {
      console.error('Error handling Telegram new message:', error);
    } finally {
      release();
    }
  }

  private async performInitialSync(instance: SyncInstance) {
    const lockKey = `telegram-initial-sync-${instance.accountId}`;

    if (lockManager.isLocked(lockKey)) {
      return;
    }

    const release = await lockManager.acquire(lockKey);

    try {
      const { client, accountId, userId } = instance;

      console.log(`Starting initial sync for Telegram account ${accountId}`);

      // Update sync state
      await prisma.syncState.update({
        where: { connectedAccountId: accountId },
        data: { status: 'syncing' },
      });

      // Get recent dialogs
      const dialogs = await client.getDialogs({ limit: 50 });

      for (const dialog of dialogs) {
        if (!dialog.isUser && !dialog.isGroup && !dialog.isChannel) {
          continue;
        }

        const chatId = dialog.id?.toString();
        if (!chatId) continue;

        const title = dialog.title || 'Unknown';
        const lastMessage = dialog.message;
        const lastMessagePreview = lastMessage?.message?.substring(0, 100) || '';
        const lastActivityAt = lastMessage?.date ? new Date(lastMessage.date * 1000) : new Date();

        // Create or update conversation
        const conversation = await prisma.conversation.upsert({
          where: {
            userId_connectedAccountId_externalConversationId: {
              userId,
              connectedAccountId: accountId,
              externalConversationId: chatId,
            },
          },
          create: {
            userId,
            connectedAccountId: accountId,
            externalConversationId: chatId,
            title,
            lastMessagePreview,
            lastActivityAt,
            unreadCount: dialog.unreadCount || 0,
          },
          update: {
            title,
            lastMessagePreview,
            lastActivityAt,
            unreadCount: dialog.unreadCount || 0,
          },
        });

        // Fetch last 20 messages from this conversation
        try {
          const messages = await client.getMessages(dialog.entity, { limit: 20 });

          for (const msg of messages) {
            if (!msg.message || !msg.id) continue;

            const sender = await msg.getSender();
            const senderId = msg.senderId?.toString() || 'unknown';
            const senderName = sender && 'firstName' in sender
              ? `${sender.firstName || ''}${sender.lastName ? ' ' + sender.lastName : ''}`
              : 'Unknown';
            const senderUsername = sender && 'username' in sender ? sender.username : undefined;

            const me = await client.getMe();
            const isOutgoing = senderId === me.id.toString();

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
                senderUsername,
                content: msg.message || '(Media)',
                type: 'text',
                direction: isOutgoing ? 'outgoing' : 'incoming',
                status: 'sent',
                timestamp: new Date(msg.date * 1000),
                metadata: {},
              },
            });
          }
        } catch (error) {
          console.error(`Error fetching messages for chat ${chatId}:`, error);
        }
      }

      // Update sync state
      await prisma.syncState.update({
        where: { connectedAccountId: accountId },
        data: {
          status: 'idle',
          lastSyncedAt: new Date(),
          errorMessage: null,
        },
      });

      console.log(`✅ Initial sync completed for Telegram account ${accountId}`);
    } catch (error) {
      console.error(`Error during initial sync for account ${instance.accountId}:`, error);

      await prisma.syncState.update({
        where: { connectedAccountId: instance.accountId },
        data: {
          status: 'error',
          errorMessage: error instanceof Error ? error.message : 'Unknown error',
        },
      });
    } finally {
      release();
    }
  }

  async initializeAllAccounts() {
    console.log('Initializing Telegram MTProto sync for all accounts...');

    try {
      const accounts = await prisma.connectedAccount.findMany({
        where: {
          provider: Provider.telegram,
          status: 'connected',
        },
      });

      for (const account of accounts) {
        try {
          await this.startPolling(account.id, account.userId);
        } catch (error) {
          console.error(`Failed to start sync for account ${account.id}:`, error);
          
          // Update account status to error
          await prisma.connectedAccount.update({
            where: { id: account.id },
            data: { status: 'error' },
          }).catch(err => console.error('Failed to update account status:', err));
        }
      }

      console.log(`Started MTProto sync for ${accounts.length} Telegram accounts`);
    } catch (error) {
      console.error('Error initializing Telegram accounts:', error);
      // Don't throw - allow server to continue running
    }
  }

  // Manual trigger for sync
  async triggerManualSync(accountId: string, userId: string) {
    const instance = this.syncInstances.get(accountId);

    if (!instance) {
      throw new Error('Account not currently syncing. Start polling first.');
    }

    await this.performInitialSync(instance);
  }
}

export const telegramPollingManager = new TelegramPollingManager();
