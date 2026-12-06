import { apiClient } from './client';
import { ConnectedAccount } from '../types';

export const integrationsApi = {
  getAccounts: async () => {
    const response = await apiClient.get<{ success: boolean; data: ConnectedAccount[] }>('/integrations/accounts');
    return response.data.data;
  },

  disconnectAccount: async (id: string) => {
    await apiClient.delete(`/integrations/accounts/${id}`);
  },

  getGmailAuthUrl: async () => {
    const response = await apiClient.get<{ success: boolean; data: { authUrl: string } }>('/integrations/gmail/auth');
    return response.data.data.authUrl;
  },

  // Telegram MTProto - Step 1: Send verification code
  initiateTelegramAuth: async (phoneNumber: string) => {
    const response = await apiClient.post<{
      success: boolean;
      data: { phoneCodeHash: string; tempSessionId: string; message: string };
    }>('/integrations/telegram/initiate', {
      phoneNumber,
    });
    return response.data.data;
  },

  // Telegram MTProto - Step 2: Verify code and complete auth
  verifyTelegramCode: async (tempSessionId: string, code: string) => {
    const response = await apiClient.post<{ success: boolean; data: ConnectedAccount }>(
      '/integrations/telegram/verify',
      {
        tempSessionId,
        code,
      }
    );
    return response.data.data;
  },

  syncGmail: async (accountId: string) => {
    await apiClient.post(`/integrations/gmail/sync/${accountId}`);
  },
};

