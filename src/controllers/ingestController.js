// src/controllers/ingestController.js
import { z } from 'zod';
import logger from '../utils/logger.js';
import { normalizePhone, computeDueAt, computeIdempotencyKey } from '../adapters/payloadAdapter.js';
import { getUserSettings, findLeadByUserDomainPhone, upsertLeadMinimal } from '../adapters/wpAdapter.js';
import { enqueueOrUpdate, enqueuePing10 } from '../repos/queueRepo.js';
import config from '../config/index.js';

// ============================
// /ingest/snapshot (desde n8n)
// ============================

const snapshotSchema = z.object({
  user_id: z.string().or(z.number()),
  dominio: z.string(),
  state: z.string(),
  phone: z.string().optional(),
  session_id: z.string().optional(),
  trace_id: z.string().optional(),
  scheduled_action_id: z.string().optional(),
  requested_at: z.string().optional(),
  metadata: z.any().optional(),
  template_id: z.string().optional(),
  text: z.string().optional(),
}).passthrough(); // conserva extras desconocidos

export async function ingestSnapshot(req, res, next) {
  try {
    const body = Array.isArray(req.body) ? req.body : [req.body];
    const parsed = body.map((item, idx) => {
      const result = snapshotSchema.safeParse(item);
      if (!result.success) {
        throw new Error(`Invalid snapshot at index ${idx}: ${result.error.message}`);
      }
      return result.data;
    });

    const results = [];
    for (const snap of parsed) {
      const userId = Number(snap.user_id);
      const dominio = String(snap.dominio);
      const stage = String(snap.state);
      const telefono = normalizePhone({ phone: snap.phone, session_id: snap.session_id });

      // 1) Settings del usuario (con defaults MVP)
      const settings = (await getUserSettings(userId)) || {};
      const userTz = settings.timezone || config.business.defaultTz;
      const quietHoursStr = settings.quiet_hours; // si no viene, payloadAdapter complementa con DEFAULT_WORK_HOURS

      // 2) Lead lookup / upsert mínimo si no existe
      let lead = await findLeadByUserDomainPhone({ userId, dominio, telefono });
      if (!lead) {
        lead = await upsertLeadMinimal({
          userId,
          dominio,
          telefono,
          payloadJson: snap,
        });
      }
      const leadId = Number(lead.lead_id);

      // 3) due_at (usa hint si viene; si no, 1er escalón de cadencia global)
      const waitHours =
        snap?.metadata?.ai_raw?.next_touch?.wait_hours ||
        config.business.cadenceHours?.[0] ||
        4;

      const dueAtUtc = computeDueAt({
        userTz,
        quietHoursStr,
        requestedAt: snap.requested_at,
        waitHours,
      });

      // 4) Idempotencia
      const idempotencyKey = computeIdempotencyKey({
        userId,
        leadId,
        stage,
        scheduledActionId: snap.scheduled_action_id,
        traceId: snap.trace_id,
        silenceSince: snap.silence_since,
        requestedAt: snap.requested_at,
      });

      // 5) Encolar/actualizar
      const r = await enqueueOrUpdate({
        userId,
        leadId,
        stage,
        idempotencyKey,
        scheduledActionId: snap.scheduled_action_id,
        traceId: snap.trace_id,
        payloadSnapshotJson: snap,
        dueAtUtc,
      });

      results.push({
        user_id: userId,
        lead_id: leadId,
        stage,
        idempotency_key: idempotencyKey,
        due_at_utc: dueAtUtc,
        upserted: !!r.insertedId,
        affected_rows: r.affectedRows,
      });
    }

    res.status(202).json({
      accepted: parsed.length,
      enqueued: results.length,
      results,
    });
  } catch (err) {
    next(err);
  }
}

// =========================================
// /ingest/activity (lead o bot habló) → ping 10m
// =========================================

const activitySchema = z.object({
  user_id: z.string().or(z.number()),
  dominio: z.string(),
  instancia_evolution_api: z.string().optional(),
  phone: z.string().optional(),
  session_id: z.string().optional(),
  direction: z.enum(['lead', 'bot']),
  last_message_at: z.string().optional(), // ISO; si no llega, usamos now UTC
  status: z.string().optional(),
  message_id: z.string().optional(),
  metadata: z.any().optional(),
}).passthrough();

export async function ingestActivity(req, res, next) {
  try {
    const body = Array.isArray(req.body) ? req.body : [req.body];
    const parsed = body.map((item, idx) => {
      const result = activitySchema.safeParse(item);
      if (!result.success) {
        throw new Error(`Invalid activity at index ${idx}: ${result.error.message}`);
      }
      return result.data;
    });

    const results = [];
    for (const act of parsed) {
      const userId = Number(act.user_id);
      const dominio = String(act.dominio);
      const telefono = normalizePhone({ phone: act.phone, session_id: act.session_id });

      // A) Resolver/crear lead mínimo
      let lead = await findLeadByUserDomainPhone({ userId, dominio, telefono });
      if (!lead) {
        lead = await upsertLeadMinimal({
          userId,
          dominio,
          telefono,
          payloadJson: act,
        });
      }
      const leadId = Number(lead.lead_id);

      // B) Encolar ping a +10 minutos (usa last_message_at si viene; si no, now)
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
          lead_id: lead?.lead_id ?? null,
          stage: 'activity-ping-10m',
          error: e?.message || 'enqueuePing10 failed',
        });
      }
    }

    res.status(202).json({
      accepted: parsed.length,
      enqueued: results.filter(r => !r.error).length,
      results,
    });
  } catch (err) {
    next(err);
  }
}
