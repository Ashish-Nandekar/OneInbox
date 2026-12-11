import { Provider } from '@prisma/client';
import { prisma } from '../utils/db';
import { GmailProvider } from '../providers/gmail/GmailProvider';
import { GmailQuotaError } from '../providers/gmail/quota';
import { config } from '../config/env';
import { io } from '../app';

interface SyncInstance {
  accountId: string;
  userId: string;
  timer?: NodeJS.Timeout;
}

export class GmailSyncManager {
  private syncInstances: Map<string, SyncInstance> = new Map();
  private running = new Map<string, Promise<void>>();
  private limits = new Map<string, { failures: number; until: number }>();
  private gmailProvider: GmailProvider;

  constructor() {
    this.gmailProvider = new GmailProvider();
  }

  async startSync(accountId: string, userId: string) {
    // Don't start if already syncing
    if (this.syncInstances.has(accountId)) {
      console.log(`Already syncing for account ${accountId}`);
      return;
    }

    const account = await prisma.connectedAccount.findUnique({
      where: { id: accountId },
    });

    if (!account || account.provider !== Provider.gmail) {
      throw new Error('Invalid Gmail account');
    }

    if (this.syncInstances.has(accountId)) return;
    const instance: SyncInstance = { accountId, userId };
    this.syncInstances.set(accountId, instance);
    void this.poll(instance);
  }

  private async poll(instance: SyncInstance) {
    const { accountId, userId } = instance;
    try {
      await this.syncAccount(accountId, userId);
    } catch (error) {
      console.warn('Gmail sync paused:', error instanceof Error ? error.message : 'Unknown error');
    } finally {
      if (this.syncInstances.get(accountId) === instance) {
        const remaining = (this.limits.get(accountId)?.until ?? 0) - Date.now();
        const interval = Math.max(1000, config.sync.gmailSyncInterval || 30000);
        instance.timer = setTimeout(() => void this.poll(instance), Math.min(2147483647, Math.max(interval, remaining)));
      }
    }
  }

  stopSync(accountId: string) {
    const instance = this.syncInstances.get(accountId);
    
    if (instance) {
      clearTimeout(instance.timer);
      this.limits.delete(accountId);
      this.syncInstances.delete(accountId);
      console.log(`Stopped Gmail sync for account ${accountId}`);
    }
  }

  stopAll() {
    for (const [accountId] of this.syncInstances) {
      this.stopSync(accountId);
    }
  }

  private async syncAccount(accountId: string, userId: string) {
    const active = this.running.get(accountId);
    if (active) return active;
    const remaining = (this.limits.get(accountId)?.until ?? 0) - Date.now();
    if (remaining > 0) throw new GmailQuotaError(remaining);

    const task = this.runSync(accountId, userId).finally(() => this.running.delete(accountId));
    this.running.set(accountId, task);
    return task;
  }

  private async runSync(accountId: string, userId: string) {
    try {
      const account = await prisma.connectedAccount.findUnique({
        where: { id: accountId },
      });

      if (!account) {
        return;
      }

      // Update sync state to syncing
      await prisma.syncState.upsert({
        where: { connectedAccountId: accountId },
        create: {
          connectedAccountId: accountId,
          status: 'syncing',
        },
        update: {
          status: 'syncing',
        },
      });

      const result = await this.gmailProvider.sync(account, userId);

      this.limits.delete(accountId);
      await prisma.syncState.update({
        where: { connectedAccountId: accountId },
        data: {
          status: 'idle',
          cursor: result.cursor,
          lastSyncedAt: new Date(),
          errorMessage: null,
        },
      });

      this.notify(accountId, userId, result.messagesCreated);
    } catch (error) {
      const quota = error instanceof GmailQuotaError ? error : undefined;
      if (quota) {
        const failures = (this.limits.get(accountId)?.failures ?? 0) + 1;
        quota.retryMs = Math.max(quota.retryMs, Math.min(900000, 60000 * 2 ** (failures - 1)));
        this.limits.set(accountId, { failures, until: Date.now() + quota.retryMs });
      }
      try {
        await prisma.syncState.update({
          where: { connectedAccountId: accountId },
          data: {
            status: 'error',
            errorMessage: error instanceof Error ? error.message : 'Gmail sync failed',
            cursor: quota?.cursor,
          },
        });
      } catch {
        console.warn('Unable to save Gmail sync error state');
      }
      if (quota?.messagesCreated) io.to(`user:${userId}`).emit('conversations:updated');
      throw error;
    }
  }

  private notify(accountId: string, userId: string, messagesCreated: number) {
    if (!messagesCreated) return;
    const room = io.to(`user:${userId}`);
    room.emit('sync:completed', { accountId, provider: 'gmail', messagesCreated });
    room.emit('conversations:updated');
  }

  async triggerManualSync(accountId: string, userId: string) {
    await this.syncAccount(accountId, userId);
  }

  async initializeAllAccounts() {
    console.log('Initializing Gmail sync for all accounts...');

    const accounts = await prisma.connectedAccount.findMany({
      where: {
        provider: Provider.gmail,
        status: 'connected',
      },
    });

    for (const account of accounts) {
      try {
        await this.startSync(account.id, account.userId);
      } catch (error) {
        console.error(`Failed to start sync for account ${account.id}:`, error);
      }
    }

    console.log(`Started sync for ${accounts.length} Gmail accounts`);
  }
}

export const gmailSyncManager = new GmailSyncManager();
