import { insertLeadStage } from '../adapters/wpAdapter.js';
import { stopPendingForLead } from '../repos/queueRepo.js';

export async function stopLead(req, res) {
  const { user_id, lead_id, reason } = req.body || {};
  if (!user_id || !lead_id) return res.status(400).json({ error: 'user_id and lead_id required' });

  await stopPendingForLead(Number(user_id), Number(lead_id), reason || 'manual stop');
  await insertLeadStage({ leadId: Number(lead_id), etapa: 'stopped', metadata: { reason: reason || 'manual stop' } });

  res.json({ user_id: Number(user_id), lead_id: Number(lead_id), status: 'STOPPED', reason: reason || 'manual stop' });
}
