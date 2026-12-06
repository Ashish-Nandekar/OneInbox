import { apiClient } from './client';
import { Conversation, Message } from '../types';

interface SearchResult {
  messageId: string;
  conversationId: string;
  conversationTitle: string;
  provider: string;
  senderName: string;
  content: string;
  timestamp: string;
  direction: string;
  snippet: string;
}

interface SearchResponse {
  query: string;
  totalResults: number;
  results: SearchResult[];
}

export interface ConversationBrief {
  summary: string;
  keyPoints: string[];
  decisions: string[];
  actionItems: Array<{ task: string; owner: string; due: string }>;
  openQuestions: string[];
  suggestedFollowUp: string;
  replyDraft: string;
  replySuggestions: Array<{ tone: string; content: string }>;
}

export const conversationsApi = {
  getConversations: async () => {
    const response = await apiClient.get<{ success: boolean; data: Conversation[] }>('/conversations');
    return response.data.data;
  },

  getConversation: async (id: string) => {
    const response = await apiClient.get<{ success: boolean; data: Conversation }>(`/conversations/${id}`);
    return response.data.data;
  },

  getMessages: async (conversationId: string) => {
    const response = await apiClient.get<{ success: boolean; data: Message[] }>(`/conversations/${conversationId}/messages`);
    return response.data.data;
  },

  createAiBrief: async (conversationId: string) => {
    const response = await apiClient.post<{ success: boolean; data: ConversationBrief }>(
      `/conversations/${conversationId}/ai-brief`,
      undefined,
      { timeout: 130000 }
    );
    return response.data.data;
  },

  sendMessage: async (conversationId: string, content: string, files: File[] = []) => {
    const body = new FormData();
    body.append('content', content);
    files.forEach((file) => body.append('attachments', file));
    const response = await apiClient.post<{ success: boolean; data: Message }>(`/conversations/${conversationId}/messages`, body, {
      // Let the browser set the multipart boundary. A manually supplied header
      // can omit the boundary Multer needs to parse the selected files.
      headers: { 'Content-Type': undefined },
      timeout: 120000,
    });
    return response.data.data;
  },

  markAsRead: async (conversationId: string) => {
    await apiClient.patch(`/conversations/${conversationId}/read`);
  },

  getFollowUps: async () => {
    const response = await apiClient.get<{ success: boolean; data: Conversation[] }>('/conversations/follow-ups');
    return response.data.data;
  },

  setFollowUp: async (conversationId: string, dueAt: string | null, note?: string) => {
    const response = await apiClient.patch(`/conversations/${conversationId}/follow-up`, { dueAt, note });
    return response.data.data;
  },

  setPriority: async (conversationId: string, isPriority: boolean) => {
    const response = await apiClient.patch(`/conversations/${conversationId}/priority`, { isPriority });
    return response.data.data as { id: string; isPriority: boolean };
  },

  deleteConversation: async (conversationId: string) => {
    await apiClient.delete(`/conversations/${conversationId}`);
  },

  searchMessages: async (query: string, filters?: {
    provider?: string;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
  }) => {
    const params = new URLSearchParams({ q: query });
    if (filters?.provider && filters.provider !== 'all') params.append('provider', filters.provider);
    if (filters?.dateFrom) params.append('dateFrom', filters.dateFrom);
    if (filters?.dateTo) params.append('dateTo', filters.dateTo);
    if (filters?.limit) params.append('limit', filters.limit.toString());
    
    const response = await apiClient.get<{ success: boolean; data: SearchResponse }>(`/conversations/search?${params.toString()}`);
    return response.data.data;
  },

  markAllReadByProvider: async (provider: string) => {
    const response = await apiClient.post(`/conversations/provider/${provider}/mark-all-read`);
    return response.data.data;
  },

  composeMessage: async (data: {
    accountId: string;
    to: string;
    subject?: string;
    content: string;
    files?: File[];
  }) => {
    const body = new FormData();
    body.append('accountId', data.accountId);
    body.append('to', data.to);
    body.append('subject', data.subject || '');
    body.append('content', data.content);
    (data.files || []).forEach((file) => body.append('attachments', file));
    const response = await apiClient.post('/conversations/compose', body, {
      headers: { 'Content-Type': undefined },
      timeout: 120000,
    });
    return response.data;
  },
};
