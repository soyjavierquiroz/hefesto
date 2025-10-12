import dispatcher from '../services/dispatcher.js';
import { listQueue as listQueueRepo } from '../repos/queueRepo.js';

export async function listQueue(req, res) {
  const { userId, limit = 50, status = 'PENDING' } = req.query;
  const items = await listQueueRepo({
    userId: userId ? Number(userId) : undefined,
    limit: Number(limit),
    status: String(status || 'PENDING')
  });
  res.json({ userId: userId || null, status, limit: Number(limit), items });
}

export async function dispatchQueue(req, res) {
  const { userId, limit = 50, dryRun = '0', verbose = '0', force = '0' } = req.query;
  const summary = await dispatcher.runOnce({
    limit: Number(limit),
    dryRun: String(dryRun) === '1',
    verbose: String(verbose) === '1',
    userId: userId ? Number(userId) : undefined,
    force: String(force) === '1'
  });
  res.json({ ...summary, userId: userId || null, limit: Number(limit), dryRun: String(dryRun) === '1', force: String(force) === '1' });
}
