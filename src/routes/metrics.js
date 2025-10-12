import { Router } from 'express';
import { metrics } from '../controllers/metricsController.js';

const router = Router();

// GET /metrics
router.get('/metrics', metrics);

export default router;
