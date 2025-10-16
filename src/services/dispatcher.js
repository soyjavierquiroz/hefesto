// src/services/dispatcher.js
import axios from 'axios';
import { DateTime } from 'luxon';
import pool from '../db/pool.js';
import logger from '../utils/logger.js';
import config from '../config/index.js';
import { getUserSettings } from '../adapters/wpAdapter.js';
import { getActivityPingSettings, getLeadBasicsWithPayload } from '../repos/pingRepo.js';

const TICK_MS = Number(process.env.DISPATCH_TICK_MS || config.loop.dispatchTickMs || 2000);
let timer = null;
let started = false;

async function fetchDueBatch(limit = 25) {
  // Trae jobs vencidos o con due_at <= now y en estado PENDING
  const [rows] = await pool.query(
    `SELECT id, user_id, lead_id, stage, idempotency_key, payload_snapshot,
            scheduled_action_id, trace_id, attempt, due_at, status
       FROM wa_bot_queue
      WHERE status = 'PENDING'
        AND (due_at IS NULL OR due_at <= UTC_TIMESTAMP())
      ORDER BY due_at ASC, id ASC
      LIMIT ?`,
    [limit]
  );
  return rows || [];
}

async function markSuccess(id, code, latencyMs) {
  await pool.query(
    `UPDATE wa_bot_queue
        SET status = 'SENT',
            last_status_code = ?,
            last_latency_ms = ?,
            sent_at = UTC_TIMESTAMP(),
            updated_at = UTC_TIMESTAMP()
      WHERE id = ?`,
    [code || 200, latencyMs || 0, id]
  );
}

async function markFailure(id, code, backoffSec = 0) {
  const nextRetry = backoffSec > 0
    ? DateTime.utc().plus({ seconds: backoffSec }).toFormat('yyyy-LL-dd HH:mm:ss')
    : null;

  await pool.query(
    `UPDATE wa_bot_queue
        SET status = 'PENDING',
            attempt = attempt + 1,
            last_status_code = ?,
            next_retry_at = ?,
            updated_at = UTC_TIMESTAMP()
      WHERE id = ?`,
    [code || 500, nextRetry, id]
  );
}

function buildDefaultWrapper({ job, lead, userTz, settings }) {
  // Estructura base que ya envías a n8n (no toque para no romper tu flujo)
  const payloadOut = {
    user_id: job.user_id,
    lead_id: job.lead_id,
    stage: job.stage,
    scheduled_action_id: job.scheduled_action_id || null,
    trace_id: job.trace_id || null,
    instancia_evolution_api: lead?.instancia_evolution_api || null,
    dominio: lead?.dominio || null,
    phone: lead?.telefono || null,
    user_timezone: userTz,
    nombre: lead?.nombre || null,
    apellido: lead?.apellido || null,
    job_id: job.id,
    idempotency_key: job.idempotency_key || null,
    payload: undefined, // se setea más abajo según caso
    attempt: (job.attempt || 0) + 1,
    sent_at: new Date().toISOString(),
  };
  return payloadOut;
}

async function processJob(job) {
  const startedAt = Date.now();
  const userId = Number(job.user_id);
  const leadId = Number(job.lead_id);

  // 1) Settings de usuario (webhook general)
  const settings = (await getUserSettings(userId)) || {};
  let webhookUrlToUse = settings.webhook_url || config.webhook.defaultUrl || null;
  let webhookTokenToUse = settings.webhook_token || null;
  const userTz = settings.timezone || config.business.defaultTz || 'UTC';

  // 2) Lead básico (para wrapper) + payload snapshot
  let lead = null;
  try {
    const [rows] = await pool.query(
      `SELECT lead_id, user_id, telefono, dominio, instancia_evolution_api, nombre, apellido
         FROM wa_bot_leads
        WHERE lead_id = ?
        LIMIT 1`,
      [leadId]
    );
    lead = rows?.[0] || null;
  } catch {}

  // 3) Construye wrapper por defecto
  let payloadOut = buildDefaultWrapper({ job, lead, userTz, settings });

  // Si hay snapshot guardado, inclúyelo por defecto
  let snapshot = null;
  if (job.payload_snapshot) {
    try { snapshot = JSON.parse(job.payload_snapshot); } catch { snapshot = job.payload_snapshot; }
  }

  const isPing10 = job.stage === 'activity-ping-10m';
  if (isPing10) {
    // 4A) para PING 10 minutos: usar webhook especial si está configurado
    const pingSet = await getActivityPingSettings(userId);
    if (pingSet?.activity_ping_url) {
      webhookUrlToUse = pingSet.activity_ping_url;
      if (pingSet.activity_ping_token) {
        webhookTokenToUse = pingSet.activity_ping_token;
      }
    }

    // 4B) Datos mínimos + payload original/parseado
    const leadBasics = await getLeadBasicsWithPayload(leadId);
    const payloadMinimal = leadBasics
      ? {
          lead_id: leadBasics.lead_id,
          user_id: leadBasics.user_id,
          nombre: leadBasics.nombre || null,
          apellido: leadBasics.apellido || null,
          phone: leadBasics.phone || null,
          dominio: leadBasics.dominio || null,
          instancia_evolution_api: leadBasics.instancia_evolution_api || null,
          payload: (leadBasics.payload !== null ? leadBasics.payload : leadBasics.payload_raw),
        }
      : {
          lead_id: leadId,
          user_id: userId,
          nombre: null,
          apellido: null,
          phone: null,
          dominio: null,
          instancia_evolution_api: null,
          payload: null,
        };

    payloadOut.stage = 'activity-ping-10m';
    payloadOut.trace_id = `ping10-${Date.now()}`;
    payloadOut.payload = payloadMinimal;
  } else {
    // 4C) Para el resto de jobs, mantenemos tu comportamiento actual:
    //     enviamos el snapshot (si existe) en "payload"
    payloadOut.payload = snapshot ?? null;
  }

  if (!webhookUrlToUse) {
    await markFailure(job.id, 404, 0);
    return { id: job.id, action: 'failed', status: 404, backoff_sec: 0 };
  }

  // 5) POST al webhook
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
  };
  if (webhookTokenToUse) {
    headers['Authorization'] = `Bearer ${webhookTokenToUse}`;
  }

  try {
    const resp = await axios.post(webhookUrlToUse, payloadOut, {
      timeout: Number(process.env.WEBHOOK_TIMEOUT_MS || config.loop.webhookTimeoutMs || 5000),
      headers,
    });
    const latency = Date.now() - startedAt;
    if (resp.status >= 200 && resp.status < 300) {
      await markSuccess(job.id, resp.status, latency);
      return { id: job.id, action: 'sent', status: resp.status, latency_ms: latency };
    } else {
      await markFailure(job.id, resp.status, 0);
      return { id: job.id, action: 'failed', status: resp.status, backoff_sec: 0 };
    }
  } catch (err) {
    const latency = Date.now() - startedAt;
    const code = err?.response?.status || 500;
    // Backoff simple: 404 sin backoff, otros 15s
    const backoff = code === 404 ? 0 : 15;
    await markFailure(job.id, code, backoff);
    return { id: job.id, action: 'failed', status: code, backoff_sec: backoff, latency_ms: latency };
  }
}

async function tick() {
  try {
    const batch = await fetchDueBatch(25);
    if (!batch.length) return;

    for (const job of batch) {
      try {
        const r = await processJob(job);
        logger.info({ msg: 'dispatcher', ...r });
      } catch (e) {
        logger.error({ msg: 'dispatcher job error', id: job.id, err: e?.message });
      }
    }
  } catch (e) {
    logger.error({ msg: 'dispatcher tick error', err: e?.message });
  }
}

function start() {
  if (started) return;
  started = true;
  logger.info({ msg: 'Dispatcher started', tick_ms: TICK_MS });
  timer = setInterval(tick, TICK_MS);
  // primera corrida rápida
  setTimeout(tick, 500).unref?.();
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  started = false;
}

export default { start, stop };
