import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { Result } from "./whatsapp";

export const MAX_WHATSAPP_ALLOWANCE = 1_000_000;
export type WhatsAppMessageType = "REMINDER" | "CONFIRMATION";
export type AttemptState = "RESERVED" | "ACCEPTED" | "SENT" | "DELIVERED" | "READ" | "FAILED" | "RETRY" | "UNKNOWN";
type ProviderState = "SENT" | "DELIVERED" | "READ" | "FAILED";
type AttemptRow = RowDataPacket & {
  attempt_id: string;
  business_id: number;
  month_start: string;
  status: AttemptState;
  quota_held: number;
  provider_message_id: string | null;
};

export function parseWhatsAppAllowance(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= 0 && amount <= MAX_WHATSAPP_ALLOWANCE ? amount : null;
}

// All reservations and allowance changes lock the business before the monthly counter.
// The UTC calendar month is fixed at reservation; late callbacks do not move credits.
export async function lockWhatsAppUsageMonth(db: PoolConnection, businessId: number) {
  const [rows] = await db.query<RowDataPacket[]>(
    "SELECT DATE_FORMAT(UTC_DATE(),'%Y-%m-01') AS month_start",
  );
  const month = String(rows[0].month_start);
  await db.execute(
    `INSERT INTO whatsapp_usage_months (business_id,month_start)
     VALUES (?,?) ON DUPLICATE KEY UPDATE month_start=whatsapp_usage_months.month_start`,
    [businessId, month],
  );
  const [usage] = await db.query<RowDataPacket[]>(
    "SELECT topup_messages,consumed_messages FROM whatsapp_usage_months WHERE business_id=? AND month_start=? FOR UPDATE",
    [businessId, month],
  );
  return {
    month,
    topup: Number(usage[0].topup_messages),
    consumed: Number(usage[0].consumed_messages),
  };
}

export async function reserveWhatsAppMessage(
  db: PoolConnection,
  businessId: number,
  attemptId: string,
  messageType: WhatsAppMessageType,
): Promise<boolean> {
  // Caller must already be inside the same transaction as the job claim.
  const [businesses] = await db.query<RowDataPacket[]>(
    "SELECT whatsapp_monthly_limit FROM businesses WHERE id=? AND is_active=TRUE FOR UPDATE",
    [businessId],
  );
  if (!businesses.length) return false;
  const limit = Number(businesses[0].whatsapp_monthly_limit);
  const { month } = await lockWhatsAppUsageMonth(db, businessId);
  const [reservation] = await db.execute<ResultSetHeader>(
    `UPDATE whatsapp_usage_months SET consumed_messages=consumed_messages+1
     WHERE business_id=? AND month_start=? AND consumed_messages < ?+topup_messages`,
    [businessId, month, limit],
  );
  if (reservation.affectedRows !== 1) return false;
  await db.execute(
    `INSERT INTO whatsapp_message_attempts (attempt_id,business_id,month_start,message_type)
     VALUES (?,?,?,?)`,
    [attemptId, businessId, month, messageType],
  );
  return true;
}

export function holdsWhatsAppCredit(state: AttemptState) {
  return state !== "FAILED" && state !== "RETRY";
}

/** Positive delivery is authoritative. Never downgrade READ or DELIVERED. */
export function nextWhatsAppAttemptState(
  current: AttemptState,
  incoming: AttemptState,
  source: "api" | "webhook",
): AttemptState {
  if (current === "READ" || incoming === "READ") return "READ";
  if (current === "DELIVERED" || incoming === "DELIVERED") return "DELIVERED";
  if (current === "FAILED" || current === "RETRY") return current;
  if (incoming === "SENT") return "SENT";
  if (source === "webhook" && incoming === "FAILED") return "FAILED";
  if (current === "SENT") return "SENT";
  if (incoming === "FAILED" || incoming === "RETRY") return incoming;
  if (current === "ACCEPTED" || incoming === "ACCEPTED") return "ACCEPTED";
  return incoming;
}

async function changeAttempt(
  db: PoolConnection,
  row: AttemptRow,
  incoming: AttemptState,
  source: "api" | "webhook",
  providerId: string | null,
) {
  if (providerId && row.provider_message_id && providerId !== row.provider_message_id) {
    throw new Error("WhatsApp message ID mismatch");
  }
  const status = nextWhatsAppAttemptState(row.status, incoming, source);
  const held = holdsWhatsAppCredit(status);
  const delta = Number(held) - Number(Boolean(row.quota_held));
  if (delta !== 0) {
    // A late, genuinely delivered callback can restore a released credit; reflect actual
    // consumption even if the limit is now lower, then block resuming further sends.
    const [update] = await db.execute<ResultSetHeader>(
      delta > 0
        ? "UPDATE whatsapp_usage_months SET consumed_messages=consumed_messages+1 WHERE business_id=? AND month_start=?"
        : "UPDATE whatsapp_usage_months SET consumed_messages=consumed_messages-1 WHERE business_id=? AND month_start=? AND consumed_messages>0",
      [row.business_id, row.month_start],
    );
    if (update.affectedRows !== 1) throw new Error("WhatsApp quota reconciliation failed");
  }
  await db.execute(
    `UPDATE whatsapp_message_attempts SET status=?,quota_held=?,provider_message_id=COALESCE(provider_message_id,?)
      WHERE attempt_id=?`,
    [status, held, providerId, row.attempt_id],
  );
}

export async function finishWhatsAppMessage(
  db: PoolConnection,
  attemptId: string,
  result: Result,
) {
  const [rows] = await db.query<AttemptRow[]>(
    "SELECT * FROM whatsapp_message_attempts WHERE attempt_id=? FOR UPDATE",
    [attemptId],
  );
  if (!rows.length) return; // Legacy attempts before the quota migration.
  const state: AttemptState = result.kind === "accepted" ? "ACCEPTED" :
    result.kind === "retry" ? "RETRY" : result.kind === "failed" ? "FAILED" : "UNKNOWN";
  await changeAttempt(db, rows[0], state, "api", result.kind === "accepted" ? result.id : null);
}

export async function reconcileWhatsAppMessage(
  db: PoolConnection,
  providerId: string,
  attemptId: string | null,
  state: ProviderState,
) {
  const [rows] = await db.query<AttemptRow[]>(
    `SELECT * FROM whatsapp_message_attempts
     WHERE provider_message_id=? OR (attempt_id=? AND provider_message_id IS NULL)
     FOR UPDATE`,
    [providerId, attemptId],
  );
  if (rows.length > 1) throw new Error("Ambiguous WhatsApp callback");
  if (rows.length === 1) await changeAttempt(db, rows[0], state, "webhook", providerId);
}

export async function recordWhatsAppQuotaAdjustment(
  db: PoolConnection,
  businessId: number,
  adminId: number,
  month: string,
  kind: "MONTHLY_LIMIT" | "TOPUP",
  amount: number,
  topupRequestId: string | null = null,
) {
  await db.execute(
    `INSERT INTO whatsapp_quota_adjustments (business_id,admin_user_id,month_start,adjustment_type,amount,topup_request_id)
     VALUES (?,?,?,?,?,?)`,
    [businessId, adminId, month, kind, amount, topupRequestId],
  );
}
