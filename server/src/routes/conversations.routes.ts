import { Router } from 'express';
import { conversationsController } from '../controllers/conversations.controller';
import { authenticateToken } from '../middleware/auth';
import { receiveAttachments } from '../middleware/attachments';
import rateLimit from 'express-rate-limit';

const aiBriefLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { code: 'AI_BRIEF_LIMIT', message: 'AI brief limit reached. Try again later.' } },
});

const router = Router();

// All routes require authentication
router.use(authenticateToken);

router.get('/', conversationsController.getConversations.bind(conversationsController));
router.get('/search', conversationsController.searchMessages.bind(conversationsController));
router.get('/follow-ups', conversationsController.getFollowUps.bind(conversationsController));
router.post('/:id/ai-brief', aiBriefLimiter, conversationsController.createAiBrief.bind(conversationsController));
router.patch('/:id/follow-up', conversationsController.setFollowUp.bind(conversationsController));
router.patch('/:id/priority', conversationsController.setPriority.bind(conversationsController));
router.post('/compose', receiveAttachments, conversationsController.composeMessage.bind(conversationsController));
router.post('/provider/:provider/mark-all-read', conversationsController.markAllReadByProvider.bind(conversationsController));
router.get('/:id', conversationsController.getConversation.bind(conversationsController));
router.get('/:id/messages', conversationsController.getMessages.bind(conversationsController));
router.post('/:id/messages', receiveAttachments, conversationsController.sendMessage.bind(conversationsController));
router.patch('/:id/read', conversationsController.markAsRead.bind(conversationsController));
router.delete('/:id', conversationsController.deleteConversation.bind(conversationsController));

export default router;
