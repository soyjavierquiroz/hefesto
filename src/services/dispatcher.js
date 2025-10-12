import axios from 'axios';
import { DateTime } from 'luxon';
import logger from '../utils/logger.js';
import config from '../config/index.js';
import {
  getDueJobs,
  markSent,
  markFailedOrRetry,
  rescheduleJob,
  getLastSentAtForLead,
  countSentSinceForLead,
  countSentSinceForUser
} from '../repos/queueRepo.js';
import { getUserSettings } from '../adapters/wpAdapter.js';
import { computeDueAt } from '../adapters/payloadAdapter.js';

// ------- Helpers de rate limit (token bucket en memoria; MVP, 1 instancia) -------
const buckets = new Map(); // userId -> { tokens, capacity, lastRefillMs }
function refillBucket(userId, capacityPerMin) {
  const now = Date.now();
  const b = buckets.get(userId) || { tokens: capacityPerMin, capacity: capacityPerMin, lastRefillMs: now };
  const elapsed = now - b.lastRefillMs;
  if (elapsed > 0) {
    const add = (elapsed / 60000) * b.capacity; // tokens/min
    b.tokens = Math.min(b.capacity, b.tokens + add);
    b.lastRefillMs = now;
  }
  buckets.set(userId, b);
  return b;
}
function tryConsume(userId, capacityPerMin) {
  const b = refillBucket(userId, capacityPerMin);
  if (b.tokens >= 1) {
    b.tokens -= 1;
    return true;
  }
  return false;
}

// ------- Cache sencilla de settings (60s) -------
const settingsCache = new Map(); // userId -> { settings, exp }
async function getSettingsCached(userId) {
  const now = Date.now();
  const cached = settingsCache.get(userId);
  if (cached && cached.exp > now) return cached.settings;
  const s = (await getUserSettings(userId)) || {};
  settingsCache.set(userId, { settings: s, exp: now + 60_000 });
  return s;
}

// ------- Backoff exponencial (int -> seconds) -------
function backoffSeconds(attempt) {
  // 1, 2, 4, 8, 16 (cap en 5min)
  const sec = Math.min(60 * 5, Math.pow(2, attempt));
  return sec;
}

// ------- Día de usuario (inicio en TZ) -------
function dayStartUtc(tz) {
  const nowLocal = DateTime.now().setZone(tz || config.business.defaultTz);
  const startLocal = nowLocal.startOf('day');
  return startLocal.toUTC().toFormat('yyyy-LL-dd HH:mm:ss');
}
function nextDayStartUtc(tz) {
  const nowLocal = DateTime.now().setZone(tz || config.business.defaultTz);
  const nextLocal = nowLocal.plus({ days: 1 }).startOf('day');
  return nextLocal.toUTC().toFormat('yyyy-LL-dd HH:mm:ss');
}

class DispatcherService {
  constructor() {
    this.running = false;
    this.timer = null;
    this.maxAttempts = 5;
  }

  start() {
    if (this.running) return;
    this.running = true;
    const tick = async () => {
      try {
        await this.runOnce({ limit: 200, dryRun: false, verbose: false, force: false });
      } catch (e) {
        logger.error({ msg: 'Dispatcher tick error', error: e?.message });
      } finally {
        this.timer = setTimeout(tick, config.loop.tickMs).unref();
      }
    };
    this.timer = setTimeout(tick, config.loop.tickMs).unref();
    logger.info({ msg: 'Dispatcher started', tick_ms: config.loop.tickMs });
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.running = false;
    logger.info({ msg: 'Dispatcher stopped' });
  }

  /**
   * Ejecuta un ciclo de despacho.
   * @param {Object} args
   * @param {number} args.limit    Máx jobs a evaluar
   * @param {boolean} args.dryRun  No envía, solo simula
   * @param {boolean} args.verbose Incluye detalles
   * @param {number} args.userId   Filtra por usuario
   * @param {boolean} args.force   Ignora due_at en la selección y omite checks de horario/spacing/caps/rpm (útil para pruebas)
   */
  async runOnce({ limit = 100, dryRun = false, verbose = false, userId: filterUserId, force = false } = {}) {
    // getDueJobs ya puede filtrar por userId y, si force=true, ignora due_at
    const selected = await getDueJobs({ limit, userId: filterUserId, force });

    const results = [];
    for (const job of selected) {
      const userId = job.user_id;
      const leadId = job.lead_id;

      // Settings del usuario
      const s = await getSettingsCached(userId);
      const userTz = s?.timezone || config.business.defaultTz;
      const quietHoursStr = s?.quiet_hours;
      const minSpacingH = Number(s?.min_hours_between_templates || 0);
      const maxPerLeadDay = Number(s?.max_msgs_per_24h || 9999);
      const rpm = Number(config.business.userRpm);
      const dailyCap = Number(config.business.userDailyCap || 100000);

      // 0) Usuario activo?
      if (!force && (s?.auto_followups_enabled === 0 || s?.auto_followups_enabled === '0')) {
        // deshabilitado -> reprograma para mañana 08:00 local
        const newDue = computeDueAt({ userTz, quietHoursStr, requestedAt: null, waitHours: 24 });
        await rescheduleJob(job.id, newDue, 'user disabled auto_followups_enabled');
        if (verbose) results.push({ id: job.id, action: 'rescheduled', reason: 'user disabled' });
        continue;
      }

      // 1) Ventana hábil (si ahora está en quiet, mueve al fin de quiet)
      if (!force) {
        const nowAdjusted = computeDueAt({ userTz, quietHoursStr, requestedAt: null, waitHours: 0 });
        const nowUtc = DateTime.utc();
        const nowAllowedUtc = DateTime.fromSQL(nowAdjusted, { zone: 'utc' });
        if (nowAllowedUtc > nowUtc.plus({ seconds: 1 })) {
          await rescheduleJob(job.id, nowAdjusted, 'outside business hours');
          if (verbose) results.push({ id: job.id, action: 'rescheduled', reason: 'outside hours', new_due: nowAdjusted });
          continue;
        }
      }

      // 2) Spacing mínimo por lead (último SENT)
      if (!force && minSpacingH > 0) {
        const lastSentAt = await getLastSentAtForLead(userId, leadId);
        if (lastSentAt) {
          const nextAllowed = DateTime.fromJSDate(lastSentAt).plus({ hours: minSpacingH });
          if (DateTime.utc() < nextAllowed) {
            const newDue = nextAllowed.toFormat('yyyy-LL-dd HH:mm:ss');
            await rescheduleJob(job.id, newDue, `min spacing ${minSpacingH}h`);
            if (verbose) results.push({ id: job.id, action: 'rescheduled', reason: 'min_spacing', new_due: newDue });
            continue;
          }
        }
      }

      // 3) Toques/día por lead
      if (!force) {
        const dayStart = dayStartUtc(userTz);
        const sentLeadToday = await countSentSinceForLead(userId, leadId, dayStart);
        if (sentLeadToday >= maxPerLeadDay) {
          const tomorrow = nextDayStartUtc(userTz);
          await rescheduleJob(job.id, tomorrow, `per-lead daily cap ${maxPerLeadDay}`);
          if (verbose) results.push({ id: job.id, action: 'rescheduled', reason: 'lead_daily_cap', new_due: tomorrow });
          continue;
        }
      }

      // 4) Cap diario por usuario
      if (!force) {
        const dayStart = dayStartUtc(userTz);
        const sentUserToday = await countSentSinceForUser(userId, dayStart);
        if (sentUserToday >= dailyCap) {
          const tomorrow = nextDayStartUtc(userTz);
          await rescheduleJob(job.id, tomorrow, `user daily cap ${dailyCap}`);
          if (verbose) results.push({ id: job.id, action: 'rescheduled', reason: 'user_daily_cap', new_due: tomorrow });
          continue;
        }
      }

      // 5) Rate limit local (RPM)
      if (!force && !tryConsume(userId, rpm)) {
        // sin tokens en este tick: lo dejamos PENDING
        if (verbose) results.push({ id: job.id, action: 'deferred', reason: 'rpm bucket empty' });
        continue;
      }

      // 6) Envío (o dryRun)
      const payloadOut = {
        user_id: userId,
        lead_id: leadId,
        stage: job.stage,
        scheduled_action_id: job.scheduled_action_id || null,
        trace_id: job.trace_id || null,
        payload: job.payload_snapshot,
        attempt: Number(job.attempt || 0) + 1,
        sent_at: new Date().toISOString()
      };

      if (dryRun) {
        if (verbose) results.push({ id: job.id, action: 'dryRun', to: s?.webhook_url || null, body_preview: payloadOut });
        continue;
      }

      if (!s?.webhook_url) {
        // No hay webhook_url -> reintento con backoff para permitir que se configure
        const bo = backoffSeconds(Number(job.attempt || 0) + 1);
        await markFailedOrRetry(job.id, {
          statusCode: 503,
          latencyMs: null,
          errorMsg: 'No webhook_url configured',
          backoffSec: bo,
          maxAttempts: this.maxAttempts
        });
        if (verbose) results.push({ id: job.id, action: 'retry', reason: 'missing webhook_url', backoff_sec: bo });
        continue;
      }

      // POST
      const started = Date.now();
      try {
        const headers = {};
        if (s?.webhook_token) headers['Authorization'] = `Bearer ${s.webhook_token}`;
        headers['Content-Type'] = 'application/json; charset=utf-8';

        const resp = await axios.post(s.webhook_url, payloadOut, {
          timeout: config.webhook.timeoutMs,
          headers
        });

        const latency = Date.now() - started;
        const code = resp.status;

        if (code < 400) {
          await markSent(job.id, code, latency);
          if (verbose) results.push({ id: job.id, action: 'sent', status: code, latency_ms: latency });
        } else {
          // 4xx que no se reintentan salvo 408/429
          const retriable = code === 408 || code === 429 || (code >= 500);
          const bo = retriable ? backoffSeconds(Number(job.attempt || 0) + 1) : 0;
          await markFailedOrRetry(job.id, {
            statusCode: code,
            latencyMs: latency,
            errorMsg: `HTTP ${code}`,
            backoffSec: bo,
            maxAttempts: this.maxAttempts
          });
          if (verbose) results.push({ id: job.id, action: retriable ? 'retry' : 'failed', status: code, backoff_sec: bo });
        }
      } catch (err) {
        const latency = Date.now() - started;
        const code = err?.response?.status || null;
        const retriable = !code || code >= 500 || code === 408 || code === 429;
        const bo = retriable ? backoffSeconds(Number(job.attempt || 0) + 1) : 0;
        await markFailedOrRetry(job.id, {
          statusCode: code,
          latencyMs: latency,
          errorMsg: err?.message || 'request error',
          backoffSec: bo,
          maxAttempts: this.maxAttempts
        });
        if (verbose) results.push({ id: job.id, action: retriable ? 'retry' : 'failed', status: code || 'ERR', backoff_sec: bo });
      }
    }

    const summary = { scanned: selected.length, details: verbose ? results : undefined };
    if (verbose) logger.info({ msg: 'dispatch runOnce', ...summary });
    return summary;
  }
}

const dispatcher = new DispatcherService();
export default dispatcher;
