// src/controllers/debugController.js
import axios from 'axios';
import logger from '../utils/logger.js';
import config from '../config/index.js';
import { getUserSettings, getLeadById } from '../adapters/wpAdapter.js';

export async function pingWebhook(req, res) {
  try {
    const userId = Number(req.query.userId || req.body.user_id);
    const leadId = req.query.leadId ? Number(req.query.leadId) : 0;
    if (!userId) return res.status(400).json({ error: 'Missing userId' });

    const s = await getUserSettings(userId);
    if (!s?.webhook_url) return res.status(400).json({ error: 'User has no webhook_url configured' });

    let dominio = null, instancia_evolution_api = null, telefono = null, nombre = null, apellido = null, lead_payload = null;
    if (leadId) {
      const lead = await getLeadById(leadId);
      dominio = lead?.dominio ?? null;
      instancia_evolution_api = lead?.instancia_evolution_api ?? null;
      telefono = lead?.telefono ?? null;
      nombre = lead?.nombre ?? null;
      apellido = lead?.apellido ?? null;
      lead_payload = lead?.payload ?? null;
    }

    const body = {
      user_id: userId,
      lead_id: leadId || 0,
      stage: 'debug-ping',
      scheduled_action_id: null,
      trace_id: `ping-${Date.now()}`,

      instancia_evolution_api,
      dominio,
      phone: telefono,
      user_timezone: s?.timezone || config.business.defaultTz,
      nombre,
      apellido,
      lead_payload,

      job_id: 0,
      idempotency_key: null,

      payload: { ping: true },
      attempt: 1,
      sent_at: new Date().toISOString()
    };

    const headers = {};
    if (s?.webhook_token) headers['Authorization'] = `Bearer ${s.webhook_token}`;
    headers['Content-Type'] = 'application/json';

    const resp = await axios.post(s.webhook_url, body, {
      timeout: config.webhook.timeoutMs,
      headers
    });

    return res.json({ status: resp.status, ok: resp.status < 400 });
  } catch (err) {
    logger.error({ msg: 'debug ping error', error: err?.message });
    return res.status(502).send('Bad Gateway');
  }
}
