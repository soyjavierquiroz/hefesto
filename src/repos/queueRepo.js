import pool from '../db/pool.js';

const TBL = 'hefesto_followups_queue';

export async function enqueueOrUpdate({
  userId, leadId, stage, idempotencyKey,
  scheduledActionId, traceId,
  payloadSnapshotJson, dueAtUtc
}) {
  const [result] = await pool.query(
    `INSERT INTO ${TBL}
       (user_id, lead_id, stage, idempotency_key, scheduled_action_id, trace_id,
        payload_snapshot, due_at, status, attempt, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, UTC_TIMESTAMP(), UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       payload_snapshot = VALUES(payload_snapshot),
       due_at = LEAST(VALUES(due_at), due_at),
       status = 'PENDING',
       next_retry_at = NULL,
       updated_at = UTC_TIMESTAMP()`,
    [
      userId, leadId, stage, idempotencyKey,
      scheduledActionId || null, traceId || null,
      JSON.stringify(payloadSnapshotJson || {}),
      dueAtUtc
    ]
  );
  return { insertedId: result.insertId || null, affectedRows: result.affectedRows };
}

export async function listQueue({ userId, status = 'PENDING', limit = 50 }) {
  const params = [];
  const where = ['1=1'];
  if (userId) { where.push('user_id = ?'); params.push(userId); }
  if (status) { where.push('status = ?'); params.push(status); }
  const [rows] = await pool.query(
    `SELECT id, user_id, lead_id, stage, idempotency_key, due_at, next_retry_at, status, attempt, last_status_code, last_latency_ms, sent_at, created_at, updated_at
       FROM ${TBL}
      WHERE ${where.join(' AND ')}
      ORDER BY due_at ASC
      LIMIT ?`,
    [...params, Number(limit)]
  );
  return rows;
}

// NEW: force = true ignora due_at para pruebas; userId opcional para filtrar.
export async function getDueJobs({ limit = 200, userId, force = false }) {
  const params = [];
  let where =
    `status = 'PENDING'
     AND (next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP())`;
  if (!force) where += ` AND due_at <= UTC_TIMESTAMP()`;
  if (userId) { where += ` AND user_id = ?`; params.push(userId); }

  const [rows] = await pool.query(
    `SELECT id, user_id, lead_id, stage, idempotency_key, scheduled_action_id, trace_id,
            JSON_EXTRACT(payload_snapshot,'$') AS payload_snapshot,
            due_at, next_retry_at, status, attempt
       FROM ${TBL}
      WHERE ${where}
      ORDER BY due_at ASC
      LIMIT ?`,
    [...params, Number(limit)]
  );
  return rows.map(r => ({
    ...r,
    payload_snapshot: typeof r.payload_snapshot === 'string'
      ? JSON.parse(r.payload_snapshot)
      : r.payload_snapshot
  }));
}

export async function getLastSentAtForLead(userId, leadId) {
  const [[row]] = await pool.query(
    `SELECT MAX(sent_at) AS last_sent_at
       FROM ${TBL}
      WHERE user_id = ? AND lead_id = ? AND status = 'SENT'`,
    [userId, leadId]
  );
  return row?.last_sent_at || null;
}

export async function countSentSinceForLead(userId, leadId, sinceUtc) {
  const [[row]] = await pool.query(
    `SELECT COUNT(*) AS cnt
       FROM ${TBL}
      WHERE user_id = ?
        AND lead_id = ?
        AND status = 'SENT'
        AND sent_at IS NOT NULL
        AND sent_at >= ?`,
    [userId, leadId, sinceUtc]
  );
  return Number(row?.cnt || 0);
}

export async function countSentSinceForUser(userId, sinceUtc) {
  const [[row]] = await pool.query(
    `SELECT COUNT(*) AS cnt
       FROM ${TBL}
      WHERE user_id = ?
        AND status = 'SENT'
        AND sent_at IS NOT NULL
        AND sent_at >= ?`,
    [userId, sinceUtc]
  );
  return Number(row?.cnt || 0);
}

export async function rescheduleJob(jobId, newDueAtUtc, reason) {
  await pool.query(
    `UPDATE ${TBL}
        SET due_at = ?, next_retry_at = NULL, updated_at = UTC_TIMESTAMP(), last_error = ?
      WHERE id = ? AND status = 'PENDING'`,
    [newDueAtUtc, reason ? `RESCHEDULE: ${reason}` : null, jobId]
  );
}

export async function markSent(jobId, statusCode, latencyMs) {
  await pool.query(
    `UPDATE ${TBL}
        SET status = 'SENT',
            last_status_code = ?,
            last_latency_ms = ?,
            sent_at = UTC_TIMESTAMP(),
            updated_at = UTC_TIMESTAMP()
      WHERE id = ? AND status = 'PENDING'`,
    [statusCode || 200, latencyMs || null, jobId]
  );
}

export async function markFailedOrRetry(jobId, { statusCode, latencyMs, errorMsg, backoffSec, maxAttempts }) {
  const [result] = await pool.query(
    `UPDATE ${TBL}
        SET attempt = attempt + 1,
            last_status_code = ?,
            last_latency_ms = ?,
            last_error = ?,
            next_retry_at = CASE
                              WHEN attempt + 1 >= ? THEN NULL
                              ELSE DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND)
                            END,
            status = CASE
                       WHEN attempt + 1 >= ? THEN 'FAILED'
                       ELSE 'PENDING'
                     END,
            updated_at = UTC_TIMESTAMP()
      WHERE id = ?`,
    [statusCode || null, latencyMs || null, errorMsg || null, maxAttempts, backoffSec || 0, maxAttempts, jobId]
  );
  return result.affectedRows > 0;
}

export async function stopPendingForLead(userId, leadId, reason) {
  await pool.query(
    `UPDATE ${TBL}
        SET status = 'STOPPED',
            last_error = ?,
            updated_at = UTC_TIMESTAMP()
      WHERE user_id = ? AND lead_id = ? AND status = 'PENDING'`,
    [reason || 'manual stop', userId, leadId]
  );
}


// en src/repos/queueRepo.js (añadir al final del archivo)
import { DateTime } from 'luxon';

export async function enqueuePing10({ userId, leadId, lastMessageAt }) {
  const ts = lastMessageAt
    ? DateTime.fromISO(lastMessageAt, { zone: 'utc' })
    : DateTime.utc();

  const due = ts.plus({ minutes: 10 }).toUTC().toFormat('yyyy-LL-dd HH:mm:ss');
  const idem = `ping10:${leadId}:${ts.toUTC().toFormat('yyyyLLddHHmm')}`;

  const payload = {
    kind: 'activity-ping-10m',
    last_message_at: ts.toISO(),
  };

  const sql = `
    INSERT INTO wa_bot_queue
      (user_id, lead_id, stage, idempotency_key, payload_snapshot, due_at, status, attempt, created_at, updated_at)
    VALUES (?, ?, 'activity-ping-10m', ?, ?, ?, 'PENDING', 0, NOW(), NOW())
    ON DUPLICATE KEY UPDATE
      due_at = VALUES(due_at),
      payload_snapshot = VALUES(payload_snapshot),
      status = 'PENDING',
      updated_at = NOW()
  `;

  const [r] = await pool.query(sql, [
    userId,
    leadId,
    idem,
    JSON.stringify(payload),
    due,
  ]);

  return {
    upserted: true,
    idempotency_key: idem,
    due_at_utc: due,
    affected_rows: r.affectedRows,
  };
}
