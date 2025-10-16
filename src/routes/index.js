// src/routes/index.js
import express from 'express';

import healthRoutes from './health.js';
import debugRoutes from './debug.js';
import ingestRoutes from './ingest.js';
import activityRoutes from './activityRoutes.js';
import queueRoutes from './queue.js';
import leadRoutes from './lead.js';
import metricsRoutes from './metrics.js';

import { listRoutes } from '../utils/routeList.js';

const router = express.Router();

/**
 * Monta cada router SIN prefijo porque cada uno ya expone su path absoluto.
 * Ejemplos (dentro de cada archivo):
 *   - health.js         → router.get('/health', ...)
 *   - debug.js          → router.post('/debug/ping-webhook', ...)
 *   - ingest.js         → router.post('/ingest/snapshot', ...)
 *   - activityRoutes.js → router.post('/ingest/activity', ...)
 *   - queue.js          → router.post('/queue/dispatch', ...) / '/queue/list'
 *   - lead.js           → router.post('/lead/stop', ...)
 *   - metrics.js        → router.get('/metrics', ...)
 */
router.use(healthRoutes);
router.use(debugRoutes);
router.use(ingestRoutes);
router.use(activityRoutes);
router.use(queueRoutes);
router.use(leadRoutes);
router.use(metricsRoutes);

// Utilidades
router.get('/__routes', (req, res) => {
  // listRoutes puede recibir app o router; aquí usamos la app principal
  res.json(listRoutes(req.app));
});

router.get('/__alive', (req, res) => res.json({ ok: true }));

export default router;
