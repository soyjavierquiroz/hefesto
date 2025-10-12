import { Router } from 'express';
import { stopLead } from '../controllers/leadController.js';

const router = Router();

// POST /lead/stop
router.post('/lead/stop', stopLead);

export default router;
