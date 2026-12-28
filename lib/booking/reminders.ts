import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { formatMysqlDateTime } from "@/lib/scheduling/time";

type Booking = {
  appointmentId: number;
  businessId: number;
  date: string;
  startMinutes: number;
};

// Appointments are local DATETIMEs. Use the same MySQL clock as the worker.
export async function insertWhatsAppReminder(
  db: PoolConnection,
  input: Booking,
) {
  const start = formatMysqlDateTime(input.date, input.startMinutes);
  await db.execute(
    `INSERT INTO appointment_reminders
 (appointment_id,business_id,channel,scheduled_at,status,attempt_count)
 SELECT ?,?,'WHATSAPP',DATE_SUB(CAST(? AS DATETIME),INTERVAL 1 DAY),'PENDING',0
 WHERE DATE_SUB(CAST(? AS DATETIME),INTERVAL 1 DAY)>NOW()`,
    [input.appointmentId, input.businessId, start, start],
  );
}

export async function rescheduleWhatsAppReminder(
  db: PoolConnection,
  input: Booking,
) {
  const keys = [input.appointmentId, input.businessId];
  // Caller locks the appointment. A changed booking invalidates the old attempt UUID.
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id FROM appointment_reminders WHERE appointment_id=? AND business_id=? AND channel='WHATSAPP' FOR UPDATE`,
    keys,
  );
  if (!rows.length) return insertWhatsAppReminder(db, input);
  const start = formatMysqlDateTime(input.date, input.startMinutes);
  await db.execute(
    `UPDATE appointment_reminders SET
 scheduled_at=DATE_SUB(CAST(? AS DATETIME),INTERVAL 1 DAY),
 status=IF(scheduled_at>NOW(),'PENDING','CANCELLED'),
 attempt_count=0,wa_attempt=NULL,wa_claimed_at=NULL,provider_message_id=NULL,
 last_error=NULL,sent_at=NULL,delivered_at=NULL,read_at=NULL
 WHERE appointment_id=? AND business_id=? AND channel='WHATSAPP'`,
    [start, ...keys],
  );
}
