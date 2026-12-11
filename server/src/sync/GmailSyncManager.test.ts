import { GmailSyncManager } from './GmailSyncManager';
import { gmailQuotaError } from '../providers/gmail/quota';

const mockList = jest.fn();
const mockGet = jest.fn();
const mockUpdate = jest.fn();
const mockEmit = jest.fn();
let cursor: string | undefined;
jest.mock('../app', () => ({ io: { to: () => ({ emit: mockEmit }) } }));
jest.mock('../config/env', () => ({ config: { google: {}, sync: { gmailSyncInterval: 30000 } } }));
jest.mock('../utils/crypto', () => ({ decrypt: () => '{}' }));
jest.mock('googleapis', () => ({ google: {
  auth: { OAuth2: jest.fn(() => ({ setCredentials: jest.fn() })) },
  gmail: () => ({ users: { threads: { list: mockList, get: mockGet } } }),
} }));
jest.mock('../utils/db', () => ({ prisma: {
  connectedAccount: { findUnique: async () => ({ id: 'a', provider: 'gmail', externalAccountId: 'me@example.com' }) },
  syncState: {
    findUnique: async () => ({ cursor }),
    upsert: jest.fn(),
    update: ({ data }: any) => {
      if (data.cursor) cursor = data.cursor;
      mockUpdate(data);
    },
  },
  conversation: { upsert: async () => ({ createdAt: new Date(), updatedAt: new Date() }), update: jest.fn() },
  message: { createMany: async () => ({ count: 1 }) },
} }));

const thread = { data: { messages: [{ id: 'm', payload: { headers: [] } }] } };
beforeEach(() => {
  jest.useFakeTimers();
  cursor = undefined;
  mockList.mockResolvedValue({ data: { threads: [{ id: 'one', historyId: '1' }, { id: 'two', historyId: '2' }] } });
  mockGet.mockResolvedValue(thread);
});
afterEach(() => { jest.useRealTimers(); });

test('concurrent refreshes share a sync and only changed threads are imported again', async () => {
  const manager = new GmailSyncManager();
  const refresh = () => manager.triggerManualSync('a', 'u');
  await Promise.all([refresh(), refresh()]);
  expect(mockList).toHaveBeenCalledTimes(1);
  await refresh();
  expect(mockGet).toHaveBeenCalledTimes(2);
  mockList.mockResolvedValueOnce({ data: { threads: [{ id: 'one', historyId: '3' }] } });
  await refresh();
  expect(mockGet).toHaveBeenCalledTimes(3);
});

test('partial quota failure preserves progress, backs off, recovers and stops', async () => {
  const manager = new GmailSyncManager();
  mockGet.mockResolvedValueOnce(thread).mockRejectedValueOnce({ code: 403, errors: [{ reason: 'rateLimitExceeded' }] })
    .mockRejectedValueOnce({ status: 429 });
  await manager.startSync('a', 'u');
  await jest.advanceTimersByTimeAsync(0);
  expect(mockUpdate.mock.calls[0][0].status).toBe('error');
  expect(mockUpdate.mock.calls[0][0]).not.toHaveProperty('lastSyncedAt');
  expect(mockEmit).not.toHaveBeenCalledWith('sync:completed', expect.anything());
  await expect(manager.triggerManualSync('a', 'u')).rejects.toMatchObject({ retryMs: 60000 });
  await jest.advanceTimersByTimeAsync(179999);
  expect(mockList).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(1);
  expect(mockGet.mock.calls.map(([params]) => params.id)).toEqual(['one', 'two', 'two', 'two']);
  expect(mockUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'idle', lastSyncedAt: expect.any(Date) }));
  manager.stopAll();
  await jest.advanceTimersByTimeAsync(60000);
  expect(mockList).toHaveBeenCalledTimes(3);
});

test('honors retry headers and distinguishes access denial from quota', () => {
  expect(gmailQuotaError({ response: { status: 429, headers: { 'retry-after': '180' } } })?.retryMs).toBe(180000);
  expect(gmailQuotaError({ code: 403, errors: [{ reason: 'forbidden' }] })).toBeUndefined();
});
