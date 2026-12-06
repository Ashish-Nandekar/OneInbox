import { Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/db';
import { providerManager } from '../providers/ProviderManager';
import { MessageDirection, MessageStatus } from '@prisma/client';
import { io } from '../app';
import { MAX_TOTAL_ATTACHMENT_SIZE } from '../middleware/attachments';
import { OutgoingAttachment } from '../types';
import { ConversationBriefError, generateConversationBrief } from '../services/conversationBrief.service';
import { decrypt } from '../utils/crypto';

const sendMessageSchema = z.object({
  content: z.string().max(10000).default(''),
});

const followUpSchema = z.object({
  dueAt: z.string().datetime().nullable(),
  note: z.string().max(500).optional(),
});
const prioritySchema = z.object({ isPriority: z.boolean() });

class AttachmentValidationError extends Error {}

function getAttachments(req: Request): OutgoingAttachment[] {
  const files = (req.files || []) as Express.Multer.File[];
  const totalSize = files.reduce((total, file) => total + file.size, 0);
  if (totalSize > MAX_TOTAL_ATTACHMENT_SIZE) {
    throw new AttachmentValidationError('Attachments must total 20 MB or less.');
  }
  return files.map((file) => ({
    filename: file.originalname,
    mimeType: file.mimetype,
    size: file.size,
    buffer: file.buffer,
  }));
}

async function attachConversationPriority<T extends { id: string }>(conversations: T[], userId: string) {
  if (conversations.length === 0) return conversations.map((conversation) => ({ ...conversation, isPriority: false }));
  try {
    const priorityRows = await prisma.$queryRaw<Array<{ id: string; isPriority: boolean }>>`
      SELECT "id", "isPriority" FROM "conversations" WHERE "userId" = ${userId}
    `;
    const priorities = new Map(priorityRows.map((row) => [row.id, row.isPriority]));
    return conversations.map((conversation) => ({ ...conversation, isPriority: priorities.get(conversation.id) || false }));
  } catch (error) {
    const databaseError = error as { code?: string; meta?: { code?: string } };
    if (databaseError.code === 'P2010' && databaseError.meta?.code === '42703') {
      console.warn('Conversation priority column is missing; run the latest Prisma migration.');
      return conversations.map((conversation) => ({ ...conversation, isPriority: false }));
    }
    throw error;
  }
}

export class ConversationsController {
  async createAiBrief(req: Request, res: Response) {
    try {
      const brief = await generateConversationBrief(req.user!.id, req.params.id);
      res.json({ success: true, data: brief });
    } catch (error) {
      if (error instanceof ConversationBriefError) {
        return res.status(error.statusCode).json({ success: false, error: { code: 'AI_BRIEF_FAILED', message: error.message } });
      }
      console.error('AI conversation brief error:', error);
      res.status(500).json({ success: false, error: { code: 'AI_BRIEF_FAILED', message: 'Failed to create conversation brief.' } });
    }
  }

  async getFollowUps(req: Request, res: Response) {
    try {
      const conversations = await prisma.conversation.findMany({
        where: { userId: req.user!.id, followUpAt: { not: null } },
        include: { connectedAccount: { select: { provider: true, displayName: true } } },
        orderBy: { followUpAt: 'asc' },
      });
      res.json({ success: true, data: await attachConversationPriority(conversations, req.user!.id) });
    } catch (error) {
      console.error('Get follow-ups error:', error);
      res.status(500).json({ success: false, error: { code: 'FETCH_FAILED', message: 'Failed to fetch follow-ups' } });
    }
  }

  async setFollowUp(req: Request, res: Response) {
    try {
      const { dueAt, note } = followUpSchema.parse(req.body);
      const existing = await prisma.conversation.findFirst({
        where: { id: req.params.id, userId: req.user!.id },
        select: { id: true },
      });
      if (!existing) {
        return res.status(404).json({ success: false, error: { code: 'CONVERSATION_NOT_FOUND', message: 'Conversation not found' } });
      }
      const conversation = await prisma.conversation.update({
        where: { id: existing.id },
        data: {
          followUpAt: dueAt ? new Date(dueAt) : null,
          followUpNote: dueAt ? (note?.trim() || null) : null,
        },
      });
      io.to(`user:${req.user!.id}`).emit('conversation:follow-up-updated', { conversationId: conversation.id });
      res.json({ success: true, data: { id: conversation.id, followUpAt: conversation.followUpAt, followUpNote: conversation.followUpNote } });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: error.errors[0].message } });
      }
      console.error('Set follow-up error:', error);
      res.status(500).json({ success: false, error: { code: 'UPDATE_FAILED', message: 'Failed to update follow-up' } });
    }
  }

  async setPriority(req: Request, res: Response) {
    try {
      const { isPriority } = prioritySchema.parse(req.body);
      const existing = await prisma.conversation.findFirst({
        where: { id: req.params.id, userId: req.user!.id },
        select: { id: true },
      });
      if (!existing) {
        return res.status(404).json({ success: false, error: { code: 'CONVERSATION_NOT_FOUND', message: 'Conversation not found' } });
      }
      await prisma.$executeRaw`
        UPDATE "conversations" SET "isPriority" = ${isPriority} WHERE "id" = ${existing.id} AND "userId" = ${req.user!.id}
      `;
      io.to(`user:${req.user!.id}`).emit('conversation:priority-updated', { conversationId: existing.id, isPriority });
      res.json({ success: true, data: { id: existing.id, isPriority } });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: error.errors[0].message } });
      }
      console.error('Set priority error:', error);
      res.status(500).json({ success: false, error: { code: 'UPDATE_FAILED', message: 'Failed to update conversation priority' } });
    }
  }

  // Get all conversations for the user
  async getConversations(req: Request, res: Response) {
    try {
      const userId = req.user!.id;

      const conversations = await prisma.conversation.findMany({
        where: { userId },
        include: {
          connectedAccount: {
            select: {
              provider: true,
              displayName: true,
            },
          },
        },
        orderBy: {
          lastActivityAt: 'desc',
        },
      });

      res.json({
        success: true,
        data: await attachConversationPriority(conversations, userId),
      });
    } catch (error) {
      console.error('Get conversations error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'FETCH_FAILED',
          message: 'Failed to fetch conversations',
        },
      });
    }
  }

  // Get single conversation
  async getConversation(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const userId = req.user!.id;

      const conversation = await prisma.conversation.findFirst({
        where: {
          id,
          userId,
        },
        include: {
          connectedAccount: {
            select: {
              provider: true,
              displayName: true,
            },
          },
        },
      });

      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'CONVERSATION_NOT_FOUND',
            message: 'Conversation not found',
          },
        });
      }

      res.json({
        success: true,
        data: (await attachConversationPriority([conversation], userId))[0],
      });
    } catch (error) {
      console.error('Get conversation error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'FETCH_FAILED',
          message: 'Failed to fetch conversation',
        },
      });
    }
  }

  // Get messages for a conversation
  async getMessages(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const userId = req.user!.id;

      // Verify conversation belongs to user
      const conversation = await prisma.conversation.findFirst({
        where: {
          id,
          userId,
        },
      });

      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'CONVERSATION_NOT_FOUND',
            message: 'Conversation not found',
          },
        });
      }

      const messages = await prisma.message.findMany({
        where: {
          conversationId: id,
        },
        orderBy: {
          timestamp: 'asc',
        },
      });

      res.json({
        success: true,
        data: messages,
      });
    } catch (error) {
      console.error('Get messages error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'FETCH_FAILED',
          message: 'Failed to fetch messages',
        },
      });
    }
  }

  // Send a message
  async sendMessage(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const userId = req.user!.id;
      const { content } = sendMessageSchema.parse(req.body);
      const attachments = getAttachments(req);
      if (!content.trim() && attachments.length === 0) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Add a message or an attachment.' } });
      }

      // Get conversation with account info
      const conversation = await prisma.conversation.findFirst({
        where: {
          id,
          userId,
        },
        include: {
          connectedAccount: true,
        },
      });

      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'CONVERSATION_NOT_FOUND',
            message: 'Conversation not found',
          },
        });
      }

      // Create pending message
      const pendingMessage = await prisma.message.create({
        data: {
          conversationId: id,
          providerMessageId: `pending_${Date.now()}`,
          senderExternalId: conversation.connectedAccount.externalAccountId,
          senderName: conversation.connectedAccount.displayName,
          content,
          type: conversation.connectedAccount.provider === 'gmail' ? 'email' : 'text',
          direction: MessageDirection.outgoing,
          status: MessageStatus.pending,
          timestamp: new Date(),
          metadata: attachments.length ? { attachments: attachments.map(({ filename, mimeType, size }) => ({ filename, mimeType, size })) } : undefined,
        },
      });

      // Emit pending message via Socket.IO
      io.to(`user:${userId}`).emit('message:new', {
        conversationId: id,
        message: pendingMessage,
      });

      // Send via provider
      try {
        const provider = providerManager.getProvider(conversation.connectedAccount.provider);

        const result = await provider.sendMessage(
          conversation.connectedAccount,
          {
            id: conversation.id,
            provider: conversation.connectedAccount.provider,
            connectedAccountId: conversation.connectedAccountId,
            externalConversationId: conversation.externalConversationId,
            title: conversation.title,
            avatarUrl: conversation.avatarUrl || undefined,
            lastMessagePreview: conversation.lastMessagePreview || undefined,
            lastActivityAt: conversation.lastActivityAt,
            unreadCount: conversation.unreadCount,
            createdAt: conversation.createdAt,
            updatedAt: conversation.updatedAt,
          },
          { content, attachments },
          userId
        );

        // Update message with actual provider message ID
        const sentMessage = await prisma.message.update({
          where: { id: pendingMessage.id },
          data: {
            providerMessageId: result.providerMessageId,
            status: result.status,
            timestamp: result.timestamp,
          },
        });

        // Update conversation
        await prisma.conversation.update({
          where: { id },
          data: {
            lastMessagePreview: (content || attachments.map((file) => file.filename).join(', ')).substring(0, 100),
            lastActivityAt: result.timestamp,
          },
        });

        // Emit success via Socket.IO
        io.to(`user:${userId}`).emit('message:sent', {
          conversationId: id,
          message: sentMessage,
        });

        res.status(201).json({
          success: true,
          data: sentMessage,
        });
      } catch (error) {
        // Update message status to failed
        const failedMessage = await prisma.message.update({
          where: { id: pendingMessage.id },
          data: {
            status: MessageStatus.failed,
          },
        });

        // Emit failure via Socket.IO
        io.to(`user:${userId}`).emit('message:failed', {
          conversationId: id,
          message: failedMessage,
        });

        throw error;
      }
    } catch (error) {
      if (error instanceof AttachmentValidationError) {
        return res.status(400).json({ success: false, error: { code: 'UPLOAD_FAILED', message: error.message } });
      }
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: error.errors[0].message,
          },
        });
      }

      console.error('Send message error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'SEND_FAILED',
          message: error instanceof Error ? error.message : 'Failed to send message',
        },
      });
    }
  }

  // Mark conversation as read
  async markAsRead(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const userId = req.user!.id;

      // Verify conversation belongs to user
      const conversation = await prisma.conversation.findFirst({
        where: { id, userId },
      });

      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Conversation not found',
          },
        });
      }

      // Reset unread count
      await prisma.conversation.update({
        where: { id },
        data: { unreadCount: 0 },
      });

      // Emit update via Socket.IO
      io.to(`user:${userId}`).emit('conversation:read', { conversationId: id });

      res.json({
        success: true,
        data: { id, unreadCount: 0 },
      });
    } catch (error) {
      console.error('Mark as read error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'UPDATE_FAILED',
          message: 'Failed to mark conversation as read',
        },
      });
    }
  }

  // Delete conversation
  async deleteConversation(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const userId = req.user!.id;

      // Verify conversation belongs to user
      const conversation = await prisma.conversation.findFirst({
        where: { id, userId },
      });

      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Conversation not found',
          },
        });
      }

      // Delete conversation (cascade deletes messages)
      await prisma.conversation.delete({
        where: { id },
      });

      // Emit update via Socket.IO
      io.to(`user:${userId}`).emit('conversation:deleted', { conversationId: id });

      res.json({
        success: true,
        data: { id },
      });
    } catch (error) {
      console.error('Delete conversation error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'DELETE_FAILED',
          message: 'Failed to delete conversation',
        },
      });
    }
  }

  // Search messages and conversations
  async searchMessages(req: Request, res: Response) {
    try {
      const userId = req.user!.id;
      const { q, provider, dateFrom, dateTo, limit = '50' } = req.query;

      if (!q || typeof q !== 'string' || q.trim().length < 2) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_QUERY',
            message: 'Search query must be at least 2 characters',
          },
        });
      }

      const searchQuery = q.trim();
      const maxResults = Math.min(parseInt(limit as string, 10) || 50, 100);

      // Build where clause
      const whereClause: any = {
        conversation: {
          userId,
        },
        OR: [
          {
            content: {
              contains: searchQuery,
              mode: 'insensitive',
            },
          },
          {
            senderName: {
              contains: searchQuery,
              mode: 'insensitive',
            },
          },
        ],
      };

      // Filter by provider
      if (provider && typeof provider === 'string') {
        whereClause.conversation = {
          ...whereClause.conversation,
          connectedAccount: {
            provider: provider,
          },
        };
      }

      // Filter by date range
      if (dateFrom || dateTo) {
        whereClause.timestamp = {};
        if (dateFrom) whereClause.timestamp.gte = new Date(dateFrom as string);
        if (dateTo) whereClause.timestamp.lte = new Date(dateTo as string);
      }

      // Search messages
      const messages = await prisma.message.findMany({
        where: whereClause,
        include: {
          conversation: {
            include: {
              connectedAccount: {
                select: {
                  provider: true,
                  displayName: true,
                },
              },
            },
          },
        },
        orderBy: {
          timestamp: 'desc',
        },
        take: maxResults,
      });

      // Format results with conversation context
      const results = messages.map((message) => ({
        messageId: message.id,
        conversationId: message.conversationId,
        conversationTitle: message.conversation.title,
        provider: message.conversation.connectedAccount.provider,
        senderName: message.senderName,
        content: message.content,
        timestamp: message.timestamp,
        direction: message.direction,
        // Include snippet with highlight context
        snippet: this.createSnippet(message.content, searchQuery),
      }));

      res.json({
        success: true,
        data: {
          query: searchQuery,
          totalResults: results.length,
          results,
        },
      });
    } catch (error) {
      console.error('Search error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'SEARCH_FAILED',
          message: 'Failed to search messages',
        },
      });
    }
  }

  // Mark all conversations as read for a provider
  async markAllReadByProvider(req: Request, res: Response) {
    try {
      const { provider } = req.params;
      const userId = req.user!.id;

      // Update all conversations for this provider
      const result = await prisma.conversation.updateMany({
        where: {
          userId,
          connectedAccount: {
            provider: provider as any,
          },
          unreadCount: {
            gt: 0,
          },
        },
        data: {
          unreadCount: 0,
        },
      });

      // Emit update via Socket.IO
      io.to(`user:${userId}`).emit('conversations:updated', {
        provider,
        action: 'mark_all_read',
      });

      res.json({
        success: true,
        data: {
          provider,
          updated: result.count,
        },
      });
    } catch (error) {
      console.error('Mark all read error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'UPDATE_FAILED',
          message: 'Failed to mark conversations as read',
        },
      });
    }
  }

  // Compose and send a new message (not a reply)
  async composeMessage(req: Request, res: Response) {
    try {
      const userId = req.user!.id;
      const { accountId, to, subject, content } = req.body;
      const attachments = getAttachments(req);

      // Validate input
      if (!accountId || !to || (!content?.trim() && attachments.length === 0)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Account ID, recipient (to), and content are required',
          },
        });
      }

      // Get connected account
      const account = await prisma.connectedAccount.findFirst({
        where: {
          id: accountId,
          userId,
        },
      });

      if (!account) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'ACCOUNT_NOT_FOUND',
            message: 'Connected account not found',
          },
        });
      }

      console.log(`📤 Composing ${account.provider} message for user ${userId}, account ${accountId}`);

      const messagingProvider = providerManager.getProvider(account.provider);

      // For Gmail, check if sendNewEmail method exists
      if (account.provider === 'gmail' && 'sendNewEmail' in messagingProvider) {
        try {
          const result = await (messagingProvider as any).sendNewEmail(
            account,
            { to, subject, content: content || '', attachments },
            userId
          );

          console.log(`✅ Gmail email sent successfully: ${result.messageId}`);

          return res.status(201).json({
            success: true,
            data: result,
          });
        } catch (error: any) {
          console.error('❌ Gmail send error:', error.message);
          return res.status(500).json({
            success: false,
            error: {
              code: 'GMAIL_SEND_FAILED',
              message: error.message || 'Failed to send email',
            },
          });
        }
      }

      // For Telegram, check if sendNewMessage method exists
      if (account.provider === 'telegram' && 'sendNewMessage' in messagingProvider) {
        // Older bot-token accounts have no MTProto session, so they cannot be
        // used by the current personal-account Telegram provider.
        let hasTelegramSession = false;
        try {
          const telegramCredentials = JSON.parse(decrypt(account.encryptedCredential)) as { sessionString?: unknown };
          hasTelegramSession = typeof telegramCredentials.sessionString === 'string' && telegramCredentials.sessionString.length > 0;
        } catch {
          // Legacy bot-token credentials are encrypted too, but do not contain an MTProto session.
        }
        if (!hasTelegramSession) {
          return res.status(409).json({
            success: false,
            error: {
              code: 'TELEGRAM_RECONNECT_REQUIRED',
              message: 'This Telegram connection uses the retired bot-token setup. Reconnect your personal Telegram account in Settings before sending.',
            },
          });
        }
        try {
          const result = await (messagingProvider as any).sendNewMessage(
            account,
            { chatId: to, content: content || '', attachments },
            userId
          );

          console.log(`✅ Telegram message sent successfully: ${result.messageId}`);

          return res.status(201).json({
            success: true,
            data: result,
          });
        } catch (error: any) {
          console.error('❌ Telegram send error:', error.message);
          return res.status(500).json({
            success: false,
            error: {
              code: 'TELEGRAM_SEND_FAILED',
              message: error.message || 'Failed to send Telegram message',
            },
          });
        }
      }

      res.status(400).json({
        success: false,
        error: {
          code: 'NOT_SUPPORTED',
          message: 'Compose message not supported for this provider',
        },
      });
    } catch (error: any) {
      if (error instanceof AttachmentValidationError) {
        return res.status(400).json({ success: false, error: { code: 'UPLOAD_FAILED', message: error.message } });
      }
      console.error('❌ Compose message error:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'COMPOSE_FAILED',
          message: error.message || 'Failed to send message',
        },
      });
    }
  }

  // Helper to create search snippet
  private createSnippet(content: string, query: string, maxLength: number = 150): string {
    const lowerContent = content.toLowerCase();
    const lowerQuery = query.toLowerCase();
    const index = lowerContent.indexOf(lowerQuery);

    if (index === -1) {
      return content.substring(0, maxLength) + (content.length > maxLength ? '...' : '');
    }

    const start = Math.max(0, index - 50);
    const end = Math.min(content.length, index + query.length + 50);
    
    let snippet = content.substring(start, end);
    
    if (start > 0) snippet = '...' + snippet;
    if (end < content.length) snippet = snippet + '...';
    
    return snippet;
  }
}

export const conversationsController = new ConversationsController();
