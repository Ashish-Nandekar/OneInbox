import { TelegramProvider } from './TelegramProvider';

const mockDestroy = jest.fn();
const mockGetMe = jest.fn();
jest.mock('telegram', () => ({
  TelegramClient: jest.fn(() => ({
    connect: jest.fn(),
    getMe: mockGetMe,
    destroy: mockDestroy,
  })),
}));
jest.mock('telegram/sessions', () => ({ StringSession: jest.fn() }));
jest.mock('../../config/env', () => ({ config: { telegram: {} } }));
jest.mock('../../utils/crypto', () => ({ decrypt: () => '{}' }));
jest.mock('../../utils/db', () => ({ prisma: {} }));

test('temporary Telegram clients are destroyed after successful validation', async () => {
  mockGetMe.mockResolvedValueOnce({ id: 1 });
  await expect(new TelegramProvider().validateCredentials('token')).resolves.toBe(true);
  expect(mockDestroy).toHaveBeenCalledTimes(1);
});

test('temporary Telegram clients are destroyed after a timeout', async () => {
  mockGetMe.mockRejectedValueOnce(new Error('TIMEOUT'));
  await expect(new TelegramProvider().validateCredentials('token')).resolves.toBe(false);
  expect(mockDestroy).toHaveBeenCalledTimes(1);
});
