// Adapter para la BD compartida (WordPress/MIDAS)
import pool from '../db/pool.js';

const TBL_LEADS = 'wa_bot_leads';
const TBL_SETTINGS = 'wa_bot_user_settings';
const TBL_STAGES = 'wa_bot_lead_stages';

export async function getUserSettings(userId) {
  const [rows] = await pool.query(
    `SELECT user_id, auto_followups_enabled, webhook_url, webhook_token, timezone, quiet_hours,
            min_hours_between_templates, max_msgs_per_24h
       FROM ${TBL_SETTINGS}
      WHERE user_id = ?
      LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

export async function findLeadByUserDomainPhone({ userId, dominio, telefono }) {
  const [rows] = await pool.query(
    `SELECT lead_id, user_id, telefono, dominio, created_at, updated_at
       FROM ${TBL_LEADS}
      WHERE user_id = ? AND dominio = ? AND telefono = ?
      ORDER BY created_at DESC, lead_id DESC
      LIMIT 1`,
    [userId, dominio, telefono]
  );
  return rows[0] || null;
}

// Inserta un lead mínimo si no existe.
// Soporta tablas donde lead_id es AUTO_INCREMENT o no.
// Si no es AUTO_INCREMENT, calcula MAX(lead_id)+1 (MVP).
export async function upsertLeadMinimal({ userId, dominio, telefono, payloadJson }) {
  const existing = await findLeadByUserDomainPhone({ userId, dominio, telefono });
  if (existing) return existing;

  // Intento 1: confiar en AUTO_INCREMENT (el caso normal)
  try {
    const [result] = await pool.query(
      `INSERT INTO ${TBL_LEADS} (user_id, telefono, instancia_evolution_api, dominio, payload)
       VALUES (?, ?, '', ?, ?)`,
      [userId, telefono, dominio, JSON.stringify(payloadJson || {})]
    );
    const lead_id = result.insertId;
    return { lead_id, user_id: userId, telefono, dominio };
  } catch (e) {
    // Intento 2: si falla por falta de AUTO_INCREMENT, calculamos lead_id a mano
    if (e && e.code) {
      const [[row]] = await pool.query(
        `SELECT COALESCE(MAX(lead_id), 0) AS max_id FROM ${TBL_LEADS}`
      );
      const nextId = Number(row?.max_id || 0) + 1;
      await pool.query(
        `INSERT INTO ${TBL_LEADS} (lead_id, user_id, telefono, instancia_evolution_api, dominio, payload)
         VALUES (?, ?, ?, '', ?, ?)`,
        [nextId, userId, telefono, dominio, JSON.stringify(payloadJson || {})]
      );
      return { lead_id: nextId, user_id: userId, telefono, dominio };
    }
    throw e;
  }
}

export async function insertLeadStage({ leadId, etapa, metadata }) {
  await pool.query(
    `INSERT INTO ${TBL_STAGES} (lead_id, etapa, metadata) VALUES (?, ?, ?)`,
    [leadId, etapa, JSON.stringify(metadata || {})]
  );
}
// --- al final de src/adapters/wpAdapter.js ---

/**
 * Obtiene datos mínimos del lead (para enriquecer el webhook).
 * @param {number} leadId
 * @returns {Promise<{lead_id:number, telefono:string|null, dominio:string|null, instancia_evolution_api:string|null} | null>}
 */
// Reemplaza tu getLeadById por esta versión:
export async function getLeadById(leadId) {
  const id = Number(leadId);
  if (!id) return null;

  const [rows] = await pool.query(
    `SELECT
        lead_id,
        telefono,
        dominio,
        instancia_evolution_api,
        nombre,
        apellido,
        payload  -- JSON: mysql2 lo entrega como objeto JS
     FROM wa_bot_leads
     WHERE lead_id = ?
     LIMIT 1`,
    [id]
  );
  return rows[0] || null;
}

