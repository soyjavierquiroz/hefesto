import { Router } from 'express';
import authIngest from '../middleware/authIngest.js';
import { ingestSnapshot } from '../controllers/ingestController.js';

const router = Router();

// POST /ingest/snapshot (acepta objeto o array)
router.post('/ingest/snapshot', authIngest, ingestSnapshot);

export default router;
