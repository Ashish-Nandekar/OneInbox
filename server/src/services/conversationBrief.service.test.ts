import { prisma } from '../utils/db';
import { config } from '../config/env';
import { ConversationBriefError, generateConversationBrief } from './conversationBrief.service';

jest.mock('../utils/db', () => ({
  prisma: { conversation: { findFirst: jest.fn() } },
}));

describe('generateConversationBrief', () => {
  const originalApiKey = config.gemini.apiKey;
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    config.gemini.apiKey = 'test-gemini-key';
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  afterAll(() => {
    config.gemini.apiKey = originalApiKey;
    global.fetch = originalFetch;
  });

  it('sends only the owner’s conversation text to Gemini and parses the brief', async () => {
    (prisma.conversation.findFirst as jest.Mock).mockResolvedValue({
      title: 'Project planning',
      connectedAccount: { provider: 'gmail' },
      messages: [{
        senderName: 'Alex',
        direction: 'incoming',
        timestamp: new Date('2026-11-24T10:00:00.000Z'),
        content: '<p>Can we meet Friday?</p>',
        metadata: { subject: 'Planning' },
      }],
    });
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          summary: 'Alex asks to meet Friday.',
          keyPoints: ['Meeting requested'],
          decisions: [],
          actionItems: [{ task: 'Reply with availability', owner: 'You', due: 'Not specified' }],
          openQuestions: ['What time works?'],
          suggestedFollowUp: 'Reply with a time.',
          replyDraft: 'Friday works for me.',
          replySuggestions: [
            { tone: 'concise', content: 'Friday works for me.' },
            { tone: 'friendly', content: 'Friday sounds great! What time were you thinking?' },
          ],
        }) }] } }],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const brief = await generateConversationBrief('user-1', 'conversation-1');

    expect(prisma.conversation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'conversation-1', userId: 'user-1' },
    }));
    expect(fetchMock).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent',
      expect.objectContaining({ headers: expect.objectContaining({ 'x-goog-api-key': 'test-gemini-key' }) })
    );
    expect(brief.summary).toBe('Alex asks to meet Friday.');
    expect(brief.replyDraft).toBe('Friday works for me.');
    expect(brief.replySuggestions).toHaveLength(2);
  });

  it('reports missing Gemini configuration without querying conversation data', async () => {
    config.gemini.apiKey = '';

    await expect(generateConversationBrief('user-1', 'conversation-1'))
      .rejects.toMatchObject<Partial<ConversationBriefError>>({ statusCode: 503 });
    expect(prisma.conversation.findFirst).not.toHaveBeenCalled();
  });

  it('does not reveal conversations owned by another user', async () => {
    (prisma.conversation.findFirst as jest.Mock).mockResolvedValue(null);

    await expect(generateConversationBrief('user-1', 'private-conversation'))
      .rejects.toMatchObject<Partial<ConversationBriefError>>({ statusCode: 404 });
    expect(global.fetch).toBe(originalFetch);
  });
});
