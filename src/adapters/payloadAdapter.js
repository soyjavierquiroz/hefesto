import { DateTime } from 'luxon';
import crypto from 'crypto';
import config from '../config/index.js';

function onlyDigits(s = '') {
  return String(s).replace(/\D+/g, '');
}

export function normalizePhone({ phone, session_id }) {
  if (phone && phone.trim()) return onlyDigits(phone);
  if (session_id && session_id.includes('@')) {
    const p = session_id.split('@')[0];
    return onlyDigits(p);
  }
  return '';
}

// "22:00-08:00" -> { start:{h,m}, end:{h,m}, crosses:true }
function parseSpan(span = '22:00-08:00') {
  const [start, end] = span.split('-');
  const [sh, sm] = (start || '22:00').split(':').map(n => parseInt(n, 10));
  const [eh, em] = (end || '08:00').split(':').map(n => parseInt(n, 10));
  const crosses = (sh > eh) || (sh === eh && sm > em);
  return { start: { h: sh, m: sm || 0 }, end: { h: eh, m: em || 0 }, crosses };
}

function isInQuiet(dtLocal, span) {
  const t = dtLocal.hour * 60 + dtLocal.minute;
  const s = span.start.h * 60 + span.start.m;
  const e = span.end.h * 60 + span.end.m;

  if (span.crosses) {
    // quiet if t >= start OR t < end
    return t >= s || t < e;
  }
  // quiet if start <= t < end
  return t >= s && t < e;
}

function nextQuietEnd(dtLocal, span) {
  if (!isInQuiet(dtLocal, span)) return dtLocal;
  const endToday = dtLocal.set({ hour: span.end.h, minute: span.end.m, second: 0, millisecond: 0 });
  if (span.crosses) {
    // ejemplo 22-08
    if (dtLocal < endToday) return endToday;         // antes de 08:00 -> hoy 08:00
    return endToday.plus({ days: 1 });               // después de 22:00 -> mañana 08:00
  }
  // ejemplo 12-14 (no cruza): si estás dentro, fin hoy a end
  return endToday <= dtLocal ? endToday.plus({ days: 1 }) : endToday;
}

export function computeDueAt({
  userTz,
  quietHoursStr,                        // si no viene: complement de DEFAULT_WORK_HOURS
  requestedAt,                          // ISO o "YYYY-MM-DD HH:mm:ss" (interpreta en TZ)
  waitHours                             // número
}) {
  const tz = userTz || config.business.defaultTz;

  // quiet_hours => si no viene, usamos complemento de DEFAULT_WORK_HOURS
  let quiet = quietHoursStr;
  if (!quiet || !quiet.includes('-')) {
    // default work hours -> quiet es el complemento
    const [ws, we] = config.business.defaultWorkHours.split('-');
    quiet = `${we}-${ws}`; // ej: 08:00-22:00 => quiet 22:00-08:00
  }
  const span = parseSpan(quiet);

  // parse requestedAt en TZ del usuario; si no viene, ahora
  let baseLocal;
  if (requestedAt && requestedAt.includes('T')) {
    // ISO -> parse en zona original y convertir a userTz
    baseLocal = DateTime.fromISO(requestedAt, { zone: 'utc' }).setZone(tz);
  } else if (requestedAt) {
    // "YYYY-MM-DD HH:mm:ss" -> interpretar en TZ del usuario
    baseLocal = DateTime.fromSQL(requestedAt, { zone: tz });
  } else {
    baseLocal = DateTime.now().setZone(tz);
  }

  const dueLocal = baseLocal.plus({ hours: Number(waitHours || 4) });
  const adjusted = isInQuiet(dueLocal, span) ? nextQuietEnd(dueLocal, span) : dueLocal;

  // devolver en formato MySQL DATETIME (UTC)
  const dueUtc = adjusted.setZone('utc');
  return dueUtc.toFormat('yyyy-LL-dd HH:mm:ss');
}

export function computeIdempotencyKey({ userId, leadId, stage, scheduledActionId, traceId, silenceSince, requestedAt }) {
  if (scheduledActionId) return `sa:${scheduledActionId}`;
  if (traceId) return `tr:${traceId}`;
  const basis = `${userId}|${leadId}|${stage}|${silenceSince || requestedAt || ''}`;
  const hash = crypto.createHash('sha256').update(basis).digest('hex').slice(0, 64);
  return `h:${hash}`;
}
