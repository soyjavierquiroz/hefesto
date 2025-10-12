import axios from 'axios';
import { getUserSettings } from '../adapters/wpAdapter.js';
import config from '../config/index.js';

export async function pingWebhook(req, res) {
  const { userId } = req.query;
  if (!userId) return res.status(400).json({ error: 'userId required' });

  const s = await getUserSettings(Number(userId));
  if (!s?.webhook_url) return res.status(400).json({ error: 'webhook_url not configured for user' });

  const headers = { 'Content-Type': 'application/json' };
  if (s?.webhook_token) headers['Authorization'] = `Bearer ${s.webhook_token}`;

  const body = {
    user_id: Number(userId),
    lead_id: 0,
    stage: 'debug-ping',
    scheduled_action_id: null,
    trace_id: `ping-${Date.now()}`,
    payload: { ping: true },
    attempt: 1,
    sent_at: new Date().toISOString()
  };

  const resp = await axios.post(s.webhook_url, body, { headers, timeout: config.webhook.timeoutMs });
  res.json({ status: resp.status, ok: resp.status < 400 });
}
