// src/services/scheduler.js
// -------------------------------------------------------------
// "Silence watcher":
// Si han pasado >= SILENCE_TRIGGER_MINUTES desde el último mensaje del BOT
// (y no hay agenda pendiente), fija base_drip_at y crea la secuencia DRIP
// (por defecto 1d, 3d, 7d). Respeta TZ y quiet hours del usuario.
// -------------------------------------------------------------

import pool from '../db/pool.js';
import logger from '../utils/logger.js';
import { DateTime } from 'luxon';
import { getUserSettings } from '../adapters/wpAdapter.js';
import { computeDueAt } from '../adapters/payloadAdapter.js';
import config from '../config/index.js';

// --------- Config con fallbacks (no rompemos nada) ----------
const SILENCE_MIN = Number(
  (config?.silence && config.silence.triggerMinutes) ??
  process.env.SILENCE_TRIGGER_MINUTES ??
  60
);

const CADENCE_STR =
  (config?.silence && config.silence.cadenceHours) ??
  process.env.SILENCE_CADENCE_HOURS ??
  '24,72,168'; // 1d,3d,7d por defecto

const DRIP_SEQ = CADENCE_STR.split(',')
  .map(s => Number(String(s).trim()))
  .filter(n => !Number.isNaN(n) && n > 0);

// Frecuencia del watcher
const TICK_MS = Number(
  (config?.scheduler && config.scheduler.tickMs) ??
  process.env.SCHEDULER_TICK_MS ??
  10000
);

// --------- Tablas (según tu esquema) ----------
const TBL_STATE = 'hefesto_lead_state';
const TBL_QUEUE = 'hefesto_followups_queue';

class SchedulerService {
  constructor() {
    this.started = false;
    this.timer = null;
  }

  start() {
    if (this.started) return;
    this.started = true;

    const tick = async () => {
      try {
        await this.runOnce();
      } catch (err) {
        logger.error({ msg: 'scheduler tick error', error: err?.message });
      } finally {
        this.timer = setTimeout(tick, TICK_MS).unref();
      }
    };

    this.timer = setTimeout(tick, TICK_MS).unref();
    logger.info({
      msg: 'Scheduler (silence watcher) started',
      tick_ms: TICK_MS,
      silence_min: SILENCE_MIN,
      seq_hours: DRIP_SEQ
    });
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.started = false;
    logger.info({ msg: 'Scheduler stopped' });
  }

  async runOnce() {
    // 1) Seleccionar candidatos:
    // - status = active
    // - sin agenda pendiente (appointment_status <> 'pending')
    // - hubo mensaje del bot (last_bot_at)
    // - el último del bot es posterior al último del lead (esperamos respuesta)
    // - silencio >= SILENCE_MIN
    // - aún no se fijó base_drip_at (idempotencia de secuencia)
    const [rows] = await pool.query(
      `SELECT user_id, lead_id, last_bot_at, last_lead_at
         FROM ${TBL_STATE}
        WHERE status = 'active'
          AND (appointment_status IS NULL OR appointment_status <> 'pending')
          AND last_bot_at IS NOT NULL
          AND (last_lead_at IS NULL OR last_bot_at > last_lead_at)
          AND TIMESTAMPDIFF(MINUTE, last_bot_at, UTC_TIMESTAMP()) >= ?
          AND base_drip_at IS NULL
        LIMIT 500`,
      [SILENCE_MIN]
    );

    if (!rows.length) return;

    for (const r of rows) {
      // 2) Fijar base_drip_at de forma atómica para evitar carrera
      const [upd] = await pool.query(
        `UPDATE ${TBL_STATE}
            SET base_drip_at = last_bot_at, updated_at = UTC_TIMESTAMP()
          WHERE user_id = ? AND lead_id = ? AND base_drip_at IS NULL`,
        [r.user_id, r.lead_id]
      );
      if (upd.affectedRows === 0) continue; // otro tick lo tomó

      // 3) Config del usuario (TZ y quiet hours)
      const s = (await getUserSettings(r.user_id)) || {};
      const userTz =
        s?.timezone ||
        config?.business?.defaultTz ||
        process.env.DEFAULT_TZ ||
        'America/La_Paz';
      const quiet = s?.quiet_hours || null;

      // 4) Base en UTC -> a local del usuario para computeDueAt
      const baseUtc = DateTime.fromJSDate(r.last_bot_at, { zone: 'utc' });
      const baseLocalStr = baseUtc.setZone(userTz).toFormat('yyyy-LL-dd HH:mm:ss');

      // Idempotencia por base + horas
      const baseStamp = baseUtc.toFormat('yyyyLLddHHmm');

      for (const h of DRIP_SEQ) {
        // due_at en UTC ajustado a ventana hábil
        const dueUtc = computeDueAt({
          userTz,
          quietHoursStr: quiet,
          requestedAt: baseLocalStr,
          waitHours: h
        }); // 'yyyy-LL-dd HH:mm:ss' UTC

        const key = `drip:${r.lead_id}:${baseStamp}:d${h}`;
        // 5) Upsert del job PENDING (stage 'drip')
        await pool.query(
          `INSERT INTO ${TBL_QUEUE}
             (user_id, lead_id, stage, idempotency_key, payload_snapshot, due_at, status, attempt, created_at, updated_at)
           VALUES (?, ?, 'drip', ?, JSON_OBJECT('type','drip','base_drip_at', ?, 'hours', ?), ?, 'PENDING', 0, UTC_TIMESTAMP(), UTC_TIMESTAMP())
           ON DUPLICATE KEY UPDATE
             due_at = VALUES(due_at),
             status = 'PENDING',
             updated_at = UTC_TIMESTAMP()`,
          [
            r.user_id,
            r.lead_id,
            key,
            baseUtc.toFormat('yyyy-LL-dd HH:mm:ss'),
            h,
            dueUtc
          ]
        );
      }

      logger.info({
        msg: 'scheduler: drip sequence created',
        user_id: r.user_id,
        lead_id: r.lead_id,
        seq_hours: DRIP_SEQ
      });
    }
  }
}

const scheduler = new SchedulerService();
export default scheduler;
