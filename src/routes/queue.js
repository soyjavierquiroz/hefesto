import { Router } from 'express';
import { listQueue, dispatchQueue } from '../controllers/queueController.js';

const router = Router();

// POST /queue/list?userId&limit=50&status=PENDING
router.post('/queue/list', listQueue);

// POST /queue/dispatch?userId&limit=50&dryRun=0&verbose=0
router.post('/queue/dispatch', dispatchQueue);

export default router;
