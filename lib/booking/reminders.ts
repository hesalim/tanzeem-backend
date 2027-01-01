import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { formatMysqlDateTime } from "@/lib/scheduling/time";

type Job = { appointmentId: number; businessId: number };
type Booking = Job & { date: string; startMinutes: number };

// Appointments are local DATETIMEs. Use the same MySQL clock as the worker.
// The generation is captured with the business switch. Re-enabling a switch
// cannot revive jobs queued before it was turned off.
export async function insertWhatsAppReminder(db: PoolConnection, input: Booking) {
  const start = formatMysqlDateTime(input.date, input.startMinutes);
  await db.execute(
    `INSERT INTO appointment_reminders
 (appointment_id,business_id,channel,message_type,feature_version,scheduled_at,status,attempt_count)
 SELECT ?,b.id,'WHATSAPP','REMINDER',b.whatsapp_reminders_version,DATE_SUB(CAST(? AS DATETIME),INTERVAL 1 DAY),'PENDING',0
 FROM businesses b WHERE b.id=? AND b.whatsapp_reminders_enabled=TRUE
 AND DATE_SUB(CAST(? AS DATETIME),INTERVAL 1 DAY)>NOW()
 ON DUPLICATE KEY UPDATE id=appointment_reminders.id`,
    [input.appointmentId, start, input.businessId, start],
  );
}

// Confirmation is only queued during creation or the first pending-to-confirmed
// transition, never on ordinary edits. A duplicate trigger cannot reset its job.
export async function insertWhatsAppConfirmation(db: PoolConnection, input: Job) {
  await db.execute(
    `INSERT INTO appointment_reminders
 (appointment_id,business_id,channel,message_type,feature_version,scheduled_at,send_before,status,attempt_count)
 SELECT a.id,b.id,'WHATSAPP','CONFIRMATION',b.whatsapp_confirmations_version,NOW(),
        DATE_ADD(NOW(),INTERVAL 60 MINUTE),'PENDING',0
 FROM appointments a JOIN businesses b ON b.id=a.business_id
 WHERE a.id=? AND a.business_id=? AND a.status='CONFIRMED' AND a.start_at>NOW()
 AND b.whatsapp_confirmations_enabled=TRUE
 ON DUPLICATE KEY UPDATE id=appointment_reminders.id`,
    [input.appointmentId, input.businessId],
  );
}

// A previously pending appointment becomes confirmed. Schedule its reminder
// from the persisted start time rather than from untrusted request data.
export async function scheduleWhatsAppOnConfirmation(db: PoolConnection, input: Job) {
  await db.execute(
    `INSERT INTO appointment_reminders
 (appointment_id,business_id,channel,message_type,feature_version,scheduled_at,status,attempt_count)
 SELECT a.id,b.id,'WHATSAPP','REMINDER',b.whatsapp_reminders_version,
        DATE_SUB(a.start_at,INTERVAL 1 DAY),'PENDING',0
 FROM appointments a JOIN businesses b ON b.id=a.business_id
 WHERE a.id=? AND a.business_id=? AND a.status='CONFIRMED'
 AND b.whatsapp_reminders_enabled=TRUE AND DATE_SUB(a.start_at,INTERVAL 1 DAY)>NOW()
 ON DUPLICATE KEY UPDATE id=appointment_reminders.id`,
    [input.appointmentId, input.businessId],
  );
  await insertWhatsAppConfirmation(db,input);
}

export async function rescheduleWhatsAppReminder(db: PoolConnection, input: Booking) {
  const keys = [input.appointmentId, input.businessId];
  // Caller locks the appointment. A changed booking invalidates the old reminder
  // attempt UUID but never touches the separate confirmation or historical usage.
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id FROM appointment_reminders
 WHERE appointment_id=? AND business_id=? AND channel='WHATSAPP' AND message_type='REMINDER' FOR UPDATE`,
    keys,
  );
  if (!rows.length) return insertWhatsAppReminder(db, input);
  const start = formatMysqlDateTime(input.date, input.startMinutes);
  await db.execute(
    `UPDATE appointment_reminders r JOIN businesses b ON b.id=r.business_id SET
 r.scheduled_at=DATE_SUB(CAST(? AS DATETIME),INTERVAL 1 DAY),
 r.status=IF(b.whatsapp_reminders_enabled=TRUE AND DATE_SUB(CAST(? AS DATETIME),INTERVAL 1 DAY)>NOW(),'PENDING','CANCELLED'),
 r.feature_version=b.whatsapp_reminders_version,
 r.attempt_count=0,r.wa_attempt=NULL,r.wa_claimed_at=NULL,r.provider_message_id=NULL,
 r.last_error=NULL,r.sent_at=NULL,r.delivered_at=NULL,r.read_at=NULL
 WHERE r.appointment_id=? AND r.business_id=? AND r.channel='WHATSAPP' AND r.message_type='REMINDER'`,
    [start, start, ...keys],
  );
}
