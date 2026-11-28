import type { PoolConnection } from "mysql2/promise";
import { toLocalDate } from "@/lib/scheduling/time";

export async function insertWhatsAppReminder(
  connection: PoolConnection,
  input: {
    appointmentId: number;
    businessId: number;
    date: string;
    startMinutes: number;
  },
) {
  const startDate = toLocalDate(input.date, input.startMinutes);
  const reminderScheduledAt = new Date(startDate.getTime() - 24 * 60 * 60 * 1000);

  if (reminderScheduledAt <= new Date()) {
    return;
  }

  await connection.execute(
    `
      INSERT INTO appointment_reminders (
        appointment_id,
        business_id,
        channel,
        scheduled_at,
        status
      )
      VALUES (?, ?, 'WHATSAPP', ?, 'PENDING')
    `,
    [input.appointmentId, input.businessId, reminderScheduledAt],
  );
}

export async function rescheduleWhatsAppReminder(
  connection: PoolConnection,
  input: {
    appointmentId: number;
    date: string;
    startMinutes: number;
  },
) {
  const startDate = toLocalDate(input.date, input.startMinutes);
  const reminderScheduledAt = new Date(startDate.getTime() - 24 * 60 * 60 * 1000);

  if (reminderScheduledAt > new Date()) {
    await connection.execute(
      `
        UPDATE appointment_reminders
        SET
          scheduled_at = ?,
          status = 'PENDING',
          attempt_count = 0,
          provider_message_id = NULL,
          last_error = NULL,
          sent_at = NULL,
          delivered_at = NULL,
          read_at = NULL
        WHERE appointment_id = ?
          AND channel = 'WHATSAPP'
      `,
      [reminderScheduledAt, input.appointmentId],
    );
    return;
  }

  await connection.execute(
    `
      UPDATE appointment_reminders
      SET status = 'CANCELLED'
      WHERE appointment_id = ?
        AND channel = 'WHATSAPP'
        AND status IN ('PENDING', 'FAILED')
    `,
    [input.appointmentId],
  );
}
