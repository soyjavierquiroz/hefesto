// src/repos/pingRepo.js
import pool from '../db/pool.js';

/**
 * Lee del settings del usuario el webhook específico para el ping de 10 min.
 */
export async function getActivityPingSettings(userId) {
  const [rows] = await pool.query(
    `SELECT activity_ping_url, activity_ping_token, timezone
       FROM wa_bot_user_settings
      WHERE user_id = ?
      LIMIT 1`,
    [userId]
  );
  const s = rows?.[0] || null;
  if (!s) return { activity_ping_url: null, activity_ping_token: null, timezone: null };
  return {
    activity_ping_url: s.activity_ping_url || null,
    activity_ping_token: s.activity_ping_token || null,
    timezone: s.timezone || 'UTC',
  };
}

/**
 * Devuelve los datos básicos del lead + el payload original.
 * payload_raw: texto tal cual está en la DB (puede ser JSON string).
 * payload: si era JSON parseable, objeto; si no, null.
 */
export async function getLeadBasicsWithPayload(leadId) {
  const [rows] = await pool.query(
    `SELECT lead_id, user_id, telefono, dominio, instancia_evolution_api, nombre, apellido, payload
       FROM wa_bot_leads
      WHERE lead_id = ?
      LIMIT 1`,
    [leadId]
  );
  const r = rows?.[0] || null;
  if (!r) return null;

  let parsedPayload = null;
  if (r.payload) {
    try { parsedPayload = JSON.parse(r.payload); } catch (_) { parsedPayload = null; }
  }

  return {
    lead_id: r.lead_id,
    user_id: r.user_id,
    phone: r.telefono,
    dominio: r.dominio,
    instancia_evolution_api: r.instancia_evolution_api,
    nombre: r.nombre,
    apellido: r.apellido,
    payload_raw: r.payload || null,
    payload: parsedPayload,
  };
}
