// src/controllers/activityController.js
import { z } from 'zod';
import logger from '../utils/logger.js';
import { normalizePhone } from '../adapters/payloadAdapter.js';
import { findLeadByUserDomainPhone, upsertLeadMinimal } from '../adapters/wpAdapter.js';
import { enqueuePing10 } from '../repos/queueRepo.js';

// Request schema: eventos de conversación (lead o bot habló)
const activitySchema = z.object({
  user_id: z.string().or(z.number()),
  dominio: z.string(),
  instancia_evolution_api: z.string().optional(),
  phone: z.string().optional(),
  session_id: z.string().optional(),
  direction: z.enum(['lead', 'bot']),
  last_message_at: z.string().optional(), // ISO UTC; si falta usamos now en enqueue
  status: z.string().optional(),
  message_id: z.string().optional(),
  metadata: z.any().optional(),
}).passthrough();

/**
 * POST /ingest/activity
 * - Upsert/lookup del lead (user_id + dominio + phone)
 * - Encola un PING hacia n8n a +10 minutos (stage: activity-ping-10m)
 */
export async function ingestActivity(req, res, next) {
  try {
    const body = Array.isArray(req.body) ? req.body : [req.body];

    const parsed = body.map((item, idx) => {
      const r = activitySchema.safeParse(item);
      if (!r.success) throw new Error(`Invalid activity at index ${idx}: ${r.error.message}`);
      return r.data;
    });

    const results = [];
    for (const act of parsed) {
      const userId = Number(act.user_id);
      const dominio = String(act.dominio);
      const telefono = normalizePhone({ phone: act.phone, session_id: act.session_id });

      // 1) Resolver/crear lead mínimo
      let lead = await findLeadByUserDomainPhone({ userId, dominio, telefono });
      if (!lead) {
        lead = await upsertLeadMinimal({
          userId, dominio, telefono, payloadJson: act,
        });
      }
      const leadId = Number(lead.lead_id);

      // 2) Encolar ping a +10 minutos (usa last_message_at si viene; si no, now UTC)
      try {
        const r = await enqueuePing10({
          userId,
          leadId,
          lastMessageAt: act.last_message_at,
        });

        results.push({
          user_id: userId,
          lead_id: leadId,
          stage: 'activity-ping-10m',
          idempotency_key: r.idempotency_key,
          due_at_utc: r.due_at_utc,
          upserted: true,
          affected_rows: r.affected_rows,
        });
      } catch (e) {
        logger.error({ msg: 'enqueuePing10 error', error: e?.message, userId, dominio, telefono });
        results.push({
          user_id: userId,
          lead_id: leadId,
          stage: 'activity-ping-10m',
          error: e?.message || 'enqueuePing10 failed',
        });
      }
    }

    return res.status(202).json({
      accepted: parsed.length,
      enqueued: results.filter(r => !r.error).length,
      results,
    });
  } catch (err) {
    return next(err);
  }
}
