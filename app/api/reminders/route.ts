import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { timingSafeEqual } from "crypto";

import pool from "@/lib/db";
import { sendWhatsAppTemplate, WhatsAppSendError } from "@/lib/whatsapp";

export const runtime = "nodejs";

const TEMPLATE_NAME = "tanzeem_appointment_reminder";
const MAX_ATTEMPTS = 3;

const RETRY_DELAYS_MINUTES = [5, 15];

function isAuthorized(request: Request): boolean {
  const secret = process.env.REMINDER_CRON_SECRET;
  const supplied = request.headers.get("x-cron-secret");

  if (!secret || !supplied) return false;

  const expectedBuffer = Buffer.from(secret);
  const suppliedBuffer = Buffer.from(supplied);

  return (
    expectedBuffer.length === suppliedBuffer.length &&
    timingSafeEqual(expectedBuffer, suppliedBuffer)
  );
}

export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const testMode = process.env.WHATSAPP_TEST_MODE === "true";

  if (!testMode && process.env.WHATSAPP_TEMPLATE_APPROVED !== "true") {
    return NextResponse.json(
      { message: "WhatsApp template is not approved yet" },
      { status: 503 },
    );
  }

  const testRecipient = process.env.WHATSAPP_TEST_RECIPIENT;

  if (testMode && !testRecipient) {
    return NextResponse.json(
      { message: "WhatsApp test recipient is not configured" },
      { status: 500 },
    );
  }

  const testReminderId = Number(process.env.WHATSAPP_TEST_REMINDER_ID);

  if (testMode && (!Number.isInteger(testReminderId) || testReminderId <= 0)) {
    return NextResponse.json(
      { message: "Invalid test reminder ID" },
      { status: 500 },
    );
  }

  const [reminders] = await pool.query<RowDataPacket[]>(
    `
 SELECT id, attempt_count
FROM appointment_reminders
  WHERE status = 'PENDING'
    AND scheduled_at <= NOW()
    ${testMode ? "AND id = ?" : ""}
  ORDER BY scheduled_at ASC
  LIMIT ${testMode ? "1" : "20"}
  `,
    testMode ? [testReminderId] : [],
  );
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const item of reminders) {
    const reminderId = Number(item.id);

    try {
      // Atomically claim the reminder.
      const [claim] = await pool.execute<ResultSetHeader>(
        `
        UPDATE appointment_reminders
        SET
          status = 'SENDING',
          attempt_count = attempt_count + 1
        WHERE id = ?
          AND status = 'PENDING'
          AND scheduled_at <= NOW()
        `,
        [reminderId],
      );

      if (claim.affectedRows !== 1) {
        skipped++;
        continue;
      }

      // Retrieve the actual appointment information.
      const [details] = await pool.query<RowDataPacket[]>(
        `
        SELECT
          ar.id AS reminder_id,
          a.status AS appointment_status,
          c.first_name AS customer_name,
          c.phone AS customer_phone,
          b.name AS business_name,

          GROUP_CONCAT(
            DISTINCT s.name
            ORDER BY s.name
            SEPARATOR ', '
          ) AS service_name,

          DATE_FORMAT(
            a.start_at,
            '%M %e, %Y'
          ) AS appointment_date,

          DATE_FORMAT(
            a.start_at,
            '%l:%i %p'
          ) AS appointment_time

        FROM appointment_reminders ar

        INNER JOIN appointments a
          ON a.id = ar.appointment_id

        INNER JOIN customers c
          ON c.id = a.customer_id

        INNER JOIN businesses b
          ON b.id = ar.business_id

        LEFT JOIN appointment_services aps
          ON aps.appointment_id = a.id

        LEFT JOIN services s
          ON s.id = aps.service_id

        WHERE ar.id = ?

        GROUP BY
          ar.id,
          a.status,
          c.first_name,
          c.phone,
          b.name,
          a.start_at

        LIMIT 1
        `,
        [reminderId],
      );

      if (
        details.length === 0 ||
        details[0].appointment_status === "CANCELLED"
      ) {
        await pool.execute(
          `
          UPDATE appointment_reminders
          SET status = 'CANCELLED'
          WHERE id = ?
            AND status = 'SENDING'
          `,
          [reminderId],
        );

        skipped++;
        continue;
      }

      const appointment = details[0];

      const recipient = testMode
        ? testRecipient!
        : String(appointment.customer_phone ?? "");

      if (!appointment.customer_phone && !testMode) {
        throw new Error("Customer phone number is missing");
      }

      const result = await sendWhatsAppTemplate(
        recipient,
        testMode ? "hello_world" : TEMPLATE_NAME,
        testMode
          ? []
          : [
              String(appointment.customer_name),
              String(appointment.business_name),
              String(appointment.service_name ?? "Appointment"),
              String(appointment.appointment_date),
              String(appointment.appointment_time),
            ],
        "en_US",
      );

      // Meta accepted the message.
      // Delivery will be confirmed separately by webhook.
      await pool.execute(
        `
        UPDATE appointment_reminders
        SET
          status = 'SENT',
          provider_message_id = ?,
          sent_at = NOW(),
          last_error = NULL
        WHERE id = ?
          AND status = 'SENDING'
        `,
        [result.messageId, reminderId],
      );

      sent++;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown WhatsApp error";

      console.error("REMINDER SEND ERROR:", reminderId, errorMessage);

      if (error instanceof WhatsAppSendError && error.outcome === "REJECTED") {
        const canRetry =
          error.retryable && Number(item.attempt_count ?? 1) < MAX_ATTEMPTS;

        if (canRetry) {
          const retryDelay =
            RETRY_DELAYS_MINUTES[Number(item.attempt_count ?? 1) - 1];

          await pool.execute(
            `
            UPDATE appointment_reminders
            SET
              status = 'PENDING',
              scheduled_at = DATE_ADD(
                NOW(),
                INTERVAL ? MINUTE
              ),
              last_error = ?
            WHERE id = ?
              AND status = 'SENDING'
            `,
            [retryDelay, errorMessage.slice(0, 4000), reminderId],
          );
        } else {
          await pool.execute(
            `
            UPDATE appointment_reminders
            SET
              status = 'FAILED',
              last_error = ?
            WHERE id = ?
              AND status = 'SENDING'
            `,
            [errorMessage.slice(0, 4000), reminderId],
          );
        }
      } else {
        // Unknown outcome: never resend automatically.
        await pool.execute(
          `
          UPDATE appointment_reminders
          SET last_error = ?
          WHERE id = ?
            AND status = 'SENDING'
          `,
          [errorMessage.slice(0, 4000), reminderId],
        );
      }

      failed++;
    }
  }

  return NextResponse.json({
    message: "Reminder processing completed",
    processed: reminders.length,
    sent,
    failed,
    skipped,
  });
}
