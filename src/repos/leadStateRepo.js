// src/repos/leadStateRepo.js
// Repositorio para hefesto_lead_state + utilidades de resolución de lead
// - Upsert de actividad (bot/lead), estado de negocio
// - Gestión de agenda explícita (recordatorio puntual -> job 'reminder-contact')

import pool from '../db/pool.js';
import { DateTime } from 'luxon';

const TBL_STATE = 'hefesto_lead_state';
const TBL_LEADS = 'wa_bot_leads';
const TBL_QUEUE = 'hefesto_followups_queue';

// ---------------- Utils ----------------
export function normalizePhone(input) {
  if (!input) return '';
  return String(input).replace(/\D+/g, '');
}

// Buscar o crear lead por (user, dominio, [instancia], telefono)
export async function resolveOrCreateLead({ userId, dominio, instancia, telefono }) {
  const tel = normalizePhone(telefono);
  const hasInst = !!instancia;

  let where = 'user_id = ? AND dominio = ? AND telefono = ?';
  const params = [userId, dominio, tel];

  if (hasInst) {
    where = 'user_id = ? AND dominio = ? AND instancia_evolution_api = ? AND telefono = ?';
    params.splice(2, 0, instancia);
  }

  const [rows] = await pool.query(
    `SELECT lead_id FROM ${TBL_LEADS} WHERE ${where} ORDER BY lead_id DESC LIMIT 1`,
    params
  );
  if (rows.length) return rows[0].lead_id;

  // crear mínimo
  const insertCols = hasInst
    ? '(user_id, dominio, instancia_evolution_api, telefono, created_at, updated_at)'
    : '(user_id, dominio, telefono, created_at, updated_at)';
  const insertVals = hasInst ? [userId, dominio, instancia, tel] : [userId, dominio, tel];

  const [ins] = await pool.query(
    `INSERT INTO ${TBL_LEADS} ${insertCols}
     VALUES (${Array(insertVals.length).fill('?').join(',')}, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
    insertVals
  );
  return ins.insertId;
}

// Upsert estado base (actividad + estado)
export async function upsertLeadState({
  userId, leadId, dominio, instancia, telefono,
  setLastBotAt = null, setLastLeadAt = null,
  setStatus = null, clearBaseDrip = false
}) {
  const tel = normalizePhone(telefono);

  await pool.query(
    `INSERT INTO ${TBL_STATE}
       (user_id, lead_id, dominio, instancia_evolution_api, telefono,
        last_bot_at, last_lead_at, status, base_drip_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       dominio = VALUES(dominio),
       instancia_evolution_api = VALUES(instancia_evolution_api),
       telefono = VALUES(telefono),
       last_bot_at = COALESCE(VALUES(last_bot_at), last_bot_at),
       last_lead_at = COALESCE(VALUES(last_lead_at), last_lead_at),
       status = COALESCE(VALUES(status), status),
       base_drip_at = CASE WHEN ? THEN NULL ELSE base_drip_at END,
       updated_at = UTC_TIMESTAMP()`,
    [
      userId, leadId, dominio, instancia || null, tel,
      setLastBotAt, setLastLeadAt, setStatus, clearBaseDrip ? new Date() : null,
      clearBaseDrip
    ]
  );
  return true;
}

// Agenda explícita → estado + job en cola (stage 'reminder-contact')
export async function setAppointment({
  userId, leadId, dominio, instancia, telefono,
  reminderUtc, note, suppressDrip = true
}) {
  await pool.query(
    `INSERT INTO ${TBL_STATE}
       (user_id, lead_id, dominio, instancia_evolution_api, telefono,
        appointment_reminder_at, appointment_status, appointment_note, updated_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       dominio = VALUES(dominio),
       instancia_evolution_api = VALUES(instancia_evolution_api),
       telefono = VALUES(telefono),
       appointment_reminder_at = VALUES(appointment_reminder_at),
       appointment_status = 'pending',
       appointment_note = VALUES(appointment_note),
       ${suppressDrip ? 'base_drip_at = NULL,' : ''}
       updated_at = UTC_TIMESTAMP()`,
    [userId, leadId, dominio, instancia || null, normalizePhone(telefono), reminderUtc, note || null]
  );

  const key = makeAppointmentKey(leadId, reminderUtc);
  await pool.query(
    `INSERT INTO ${TBL_QUEUE}
       (user_id, lead_id, stage, idempotency_key, payload_snapshot, due_at, status, attempt, created_at, updated_at)
     VALUES (?, ?, 'reminder-contact', ?, JSON_OBJECT('type','appointment'), ?, 'PENDING', 0, UTC_TIMESTAMP(), UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       due_at = VALUES(due_at),
       status = 'PENDING',
       updated_at = UTC_TIMESTAMP()`,
    [userId, leadId, key, reminderUtc]
  );

  return true;
}

export async function cancelAppointment({ userId, leadId }) {
  await pool.query(
    `UPDATE ${TBL_STATE}
       SET appointment_status = 'cancelled', updated_at = UTC_TIMESTAMP()
     WHERE user_id = ? AND lead_id = ?`,
    [userId, leadId]
  );
  await pool.query(
    `UPDATE ${TBL_QUEUE}
       SET status = 'STOPPED', last_error = 'appointment cancelled', updated_at = UTC_TIMESTAMP()
     WHERE user_id = ? AND lead_id = ? AND stage = 'reminder-contact' AND status = 'PENDING'`,
    [userId, leadId]
  );
}

function makeAppointmentKey(leadId, reminderUtc) {
  const dt = DateTime.fromSQL(reminderUtc, { zone: 'utc' });
  const stamp = dt.isValid ? dt.toFormat('yyyyLLddHHmm') : 'invalid';
  return `appt:${leadId}:${stamp}`;
}
