export class GmailQuotaError extends Error {
  cursor?: string;
  messagesCreated = 0;

  constructor(public retryMs: number) {
    super('Gmail rate limit reached. Sync will retry automatically.');
  }
}

export function gmailQuotaError(error: unknown): GmailQuotaError | undefined {
  const api = error as {
    code?: number;
    status?: number;
    errors?: { reason?: string }[];
    response?: {
      status?: number;
      headers?: Record<string, string>;
      data?: { error?: { errors?: { reason?: string }[] } };
    };
  };
  const status = Number(api?.response?.status ?? api?.status ?? api?.code);
  const reasons = api?.errors ?? api?.response?.data?.error?.errors;
  if (status !== 429 && !(status === 403 && reasons?.some(({ reason }) =>
    ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded'].includes(reason ?? '')
  ))) return;

  const header = api.response?.headers?.['retry-after'];
  const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header ?? '') - Date.now();
  return new GmailQuotaError(Number.isFinite(delay) ? Math.max(0, delay) : 0);
}
