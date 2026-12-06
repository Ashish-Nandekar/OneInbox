import { AuthService } from './auth.service';
import { prisma } from '../utils/db';

jest.mock('../utils/db', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
  },
}));

jest.mock('bcryptjs', () => ({
  hash: jest.fn().mockResolvedValue('hashed-password'),
  compare: jest.fn().mockResolvedValue(true),
}));

describe('AuthService', () => {
  const service = new AuthService();

  beforeEach(() => jest.clearAllMocks());

  it('rejects registration when the email already exists', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: 'existing' });

    await expect(service.register('Alex', 'alex@example.com', 'password123'))
      .rejects.toThrow('User already exists');
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('hashes the password and excludes it from the registration result', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.user.create as jest.Mock).mockResolvedValue({
      id: 'user-1', name: 'Alex', email: 'alex@example.com', password: 'hashed-password',
    });

    const result = await service.register('Alex', 'alex@example.com', 'password123');

    expect(prisma.user.create).toHaveBeenCalledWith({
      data: { name: 'Alex', email: 'alex@example.com', password: 'hashed-password' },
    });
    expect(result.user).toEqual({ id: 'user-1', name: 'Alex', email: 'alex@example.com' });
    expect(result).not.toHaveProperty('password');
    expect(result.token).toEqual(expect.any(String));
  });

  it('rejects login when the password does not match', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1', name: 'Alex', email: 'alex@example.com', password: 'hashed-password',
    });
    const bcrypt = jest.requireMock('bcryptjs') as { compare: jest.Mock };
    bcrypt.compare.mockResolvedValueOnce(false);

    await expect(service.login('alex@example.com', 'wrong-password'))
      .rejects.toThrow('Invalid credentials');
  });
});
