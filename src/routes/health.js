import { Router } from 'express';
import { health } from '../controllers/healthController.js';
import { listRoutes } from '../utils/routeList.js';

const router = Router();

// GET /health
router.get('/health', health);

// GET /__routes
router.get('/__routes', (req, res) => {
  const routes = listRoutes(req.app);
  res.json(routes);
});

export default router;
