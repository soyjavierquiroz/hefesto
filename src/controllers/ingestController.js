import { z } from 'zod';
import { normalizePhone, computeDueAt, computeIdempotencyKey } from '../adapters/payloadAdapter.js';
import { getUserSettings, findLeadByUserDomainPhone, upsertLeadMinimal } from '../adapters/wpAdapter.js';
import { enqueueOrUpdate } from '../repos/queueRepo.js';
import config from '../config/index.js';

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
  text: z.string().optional()
}).passthrough(); // conserva extras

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

      // 1) Settings usuario (con defaults MVP)
      const settings = (await getUserSettings(userId)) || {};
      const userTz = settings.timezone || config.business.defaultTz;
      const quietHoursStr = settings.quiet_hours; // si no viene, adapter usará complemento de DEFAULT_WORK_HOURS

      // 2) Lead lookup / upsert mínimo si no existe
      let lead = await findLeadByUserDomainPhone({ userId, dominio, telefono });
      if (!lead) {
        lead = await upsertLeadMinimal({
          userId, dominio, telefono, payloadJson: snap
        });
      }
      const leadId = Number(lead.lead_id);

      // 3) Calcular due_at (usa hint si viene, si no 1er escalón de cadencia)
      const waitHours = snap?.metadata?.ai_raw?.next_touch?.wait_hours || config.business.cadenceHours[0] || 4;
      const dueAtUtc = computeDueAt({
        userTz,
        quietHoursStr,
        requestedAt: snap.requested_at,
        waitHours
      });

      // 4) Idempotencia
      const idempotencyKey = computeIdempotencyKey({
        userId, leadId, stage,
        scheduledActionId: snap.scheduled_action_id,
        traceId: snap.trace_id,
        silenceSince: snap.silence_since,
        requestedAt: snap.requested_at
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
        dueAtUtc
      });

      results.push({
        user_id: userId,
        lead_id: leadId,
        stage,
        idempotency_key: idempotencyKey,
        due_at_utc: dueAtUtc,
        upserted: !!r.insertedId,
        affected_rows: r.affectedRows
      });
    }

    res.status(202).json({
      accepted: parsed.length,
      enqueued: results.length,
      results
    });
  } catch (err) {
    next(err);
  }
}
