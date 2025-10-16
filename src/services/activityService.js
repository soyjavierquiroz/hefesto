// src/services/activityService.js
// Servicio para /ingest/activity: actividad bot/lead, estados y agenda explícita

import { DateTime } from 'luxon';
import { getUserSettings } from '../adapters/wpAdapter.js';
import { computeDueAt } from '../adapters/payloadAdapter.js';
import {
  resolveOrCreateLead,
  upsertLeadState,
  setAppointment,
  cancelAppointment,
  normalizePhone
} from '../repos/leadStateRepo.js';

export async function handleActivity(item) {
  const {
    user_id, dominio, instancia_evolution_api, phone,
    direction, last_message_at,
    status, reminder_at, reminder_in, cancel, note, suppress_drip
  } = item;

  const userId = Number(user_id);
  const instancia = instancia_evolution_api || null;
  const telefono = normalizePhone(phone);

  if (!userId || !dominio || !telefono) {
    return { ok: false, error: 'Missing user_id/dominio/phone' };
  }

  const leadId = await resolveOrCreateLead({ userId, dominio, instancia, telefono });

  // estados "duros": opt_out / won / waitlist / stopped
  if (status && ['opt_out','won','waitlist','stopped'].includes(status)) {
    await upsertLeadState({
      userId, leadId, dominio, instancia, telefono,
      setLastBotAt: direction === 'bot' ? toUtcSql(last_message_at) : null,
      setLastLeadAt: direction === 'lead' ? toUtcSql(last_message_at) : null,
      setStatus: status,
      clearBaseDrip: true
    });
    return { ok: true, lead_id: leadId, status_applied: status };
  }

  // agenda explícita
  if (status === 'schedule_contact') {
    if (cancel) {
      await cancelAppointment({ userId, leadId });
      return { ok: true, lead_id: leadId, appointment: 'cancelled' };
    }
    const whenUtc = await resolveAppointmentUtc(userId, reminder_at, reminder_in);
    await setAppointment({
      userId, leadId, dominio, instancia, telefono,
      reminderUtc: whenUtc,
      note: note || null,
      suppressDrip: suppress_drip !== false
    });
    // refrescar actividad si vino
    await upsertLeadState({
      userId, leadId, dominio, instancia, telefono,
      setLastBotAt: direction === 'bot' ? toUtcSql(last_message_at) : null,
      setLastLeadAt: direction === 'lead' ? toUtcSql(last_message_at) : null,
      setStatus: 'active',
      clearBaseDrip: true
    });
    return { ok: true, lead_id: leadId, appointment: 'pending', reminder_at_utc: whenUtc };
  }

  // actividad normal
  await upsertLeadState({
    userId, leadId, dominio, instancia, telefono,
    setLastBotAt: direction === 'bot' ? toUtcSql(last_message_at) : null,
    setLastLeadAt: direction === 'lead' ? toUtcSql(last_message_at) : null,
    setStatus: 'active',
    clearBaseDrip: true
  });

  return { ok: true, lead_id: leadId };
}

// ---------------- Helpers ----------------
function toUtcSql(ts) {
  if (!ts) return null;
  const i = DateTime.fromISO(ts);
  if (i.isValid) return i.toUTC().toFormat('yyyy-LL-dd HH:mm:ss');
  const s = DateTime.fromSQL(ts, { zone: 'utc' });
  return s.isValid ? s.toUTC().toFormat('yyyy-LL-dd HH:mm:ss') : null;
}

async function resolveAppointmentUtc(userId, reminder_at, reminder_in) {
  const s = await getUserSettings(userId);
  const userTz = s?.timezone || 'America/La_Paz';
  const quiet = s?.quiet_hours || null;

  let baseLocal;
  if (reminder_at) {
    const iso = DateTime.fromISO(reminder_at);
    baseLocal = iso.isValid && iso.offset !== 0
      ? iso.setZone(userTz)
      : DateTime.fromISO(reminder_at, { zone: userTz });
  } else {
    const nowLocal = DateTime.now().setZone(userTz);
    baseLocal = nowLocal.plus({
      days: Number(reminder_in?.days || 0),
      hours: Number(reminder_in?.hours || 0),
      minutes: Number(reminder_in?.minutes || 0)
    });
  }

  const baseLocalStr = baseLocal.toFormat('yyyy-LL-dd HH:mm:ss');
  // computeDueAt ajusta a ventana hábil con waitHours=0
  const adjustedUtc = computeDueAt({
    userTz,
    quietHoursStr: quiet,
    requestedAt: baseLocalStr,
    waitHours: 0
  });
  return adjustedUtc; // 'yyyy-LL-dd HH:mm:ss' UTC
}
