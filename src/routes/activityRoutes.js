// src/routes/activityRoutes.js
import { Router } from 'express';
import { ingestActivity } from '../controllers/activityController.js';
import authIngest from '../middleware/authIngest.js';

const router = Router();

/**
 * Exponemos AMBAS rutas por compatibilidad:
 *  - POST /activity
 *  - POST /ingest/activity
 * Ambas usan el mismo controller y el mismo middleware de auth.
 */
router.post('/activity', authIngest, ingestActivity);
router.post('/ingest/activity', authIngest, ingestActivity);

export default router;
