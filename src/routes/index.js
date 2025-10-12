import { Router } from 'express';
import health from './health.js';
import ingest from './ingest.js';
import queue from './queue.js';
import debug from './debug.js';
import lead from './lead.js';
import metrics from './metrics.js';

const router = Router();

// Montaje único, sin duplicados
router.use(health);
router.use(ingest);
router.use(queue);
router.use(debug);
router.use(lead);
router.use(metrics);

export default router;
