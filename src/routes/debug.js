import { Router } from 'express';
import { pingWebhook } from '../controllers/debugController.js';

const router = Router();

// POST /debug/ping-webhook?userId
router.post('/debug/ping-webhook', pingWebhook);

export default router;
