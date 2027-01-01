import { randomUUID, timingSafeEqual } from "node:crypto";
import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import pool from "@/lib/db";
import {
  internationalPhone,
  sendWhatsAppMessage,
  senderConfig,
  type Result,
} from "@/lib/whatsapp";

import { reserveWhatsAppMessage, finishWhatsAppMessage, type WhatsAppMessageType } from "@/lib/whatsappQuota";

export const runtime = "nodejs";

async function claim(id: string, messageType: WhatsAppMessageType) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const [rows] = await db.query<RowDataPacket[]>(
      `
 SELECT r.attempt_count,r.business_id,a.customer_id,c.first_name,c.phone,b.name,
 DATE_FORMAT(a.start_at,'%e %M %Y') AS day_label,DATE_FORMAT(a.start_at,'%l:%i %p') AS time_label,
 (SELECT GROUP_CONCAT(DISTINCT s.name ORDER BY s.name SEPARATOR ', ')
 FROM appointment_services p JOIN services s ON s.id=p.service_id AND s.business_id=r.business_id
 WHERE p.appointment_id=a.id) AS services
 FROM appointment_reminders r
 JOIN appointments a ON a.id=r.appointment_id AND a.business_id=r.business_id
 JOIN customers c ON c.id=a.customer_id AND c.business_id=r.business_id AND c.is_active=1
 JOIN businesses b ON b.id=r.business_id AND b.is_active=1
 AND (b.subscription_expires_at IS NULL OR b.subscription_expires_at>NOW())
 WHERE r.id=? AND r.status='PENDING' AND r.channel='WHATSAPP' AND r.scheduled_at<=NOW()
 AND a.status='CONFIRMED' AND a.start_at>NOW()
 AND r.message_type=?
 AND (
  (r.message_type='REMINDER' AND b.whatsapp_reminders_enabled=TRUE AND r.feature_version=b.whatsapp_reminders_version)
  OR
  (r.message_type='CONFIRMATION' AND b.whatsapp_confirmations_enabled=TRUE AND r.feature_version=b.whatsapp_confirmations_version
    AND r.send_before IS NOT NULL AND r.send_before>NOW())
 )
 FOR UPDATE`,
      [id, messageType],
    );
    const row = rows[0];
    const phone = row && internationalPhone(row.phone ?? "");
    const consentTable = messageType === "CONFIRMATION" ? "whatsapp_confirmation_consent" : "whatsapp_reminder_consent";
    const [consent] = phone
      ? await db.query<RowDataPacket[]>(
          `
 SELECT 1 FROM ${consentTable} WHERE business_id=? AND customer_id=? AND phone=?
 AND granted_at<=NOW() AND revoked_at IS NULL AND TRIM(evidence)<>'' FOR UPDATE`,
          [row.business_id, row.customer_id, phone],
        )
      : [[]];
    const attempt = randomUUID();
    const count = Number(row?.attempt_count ?? 0) + 1;
    if (
      !phone ||
      !consent.length ||
      count > 3 ||
      !row.services ||
      !row.first_name?.trim() ||
      !row.name?.trim()
    ) {
      await db.execute(
        `UPDATE appointment_reminders SET status='CANCELLED',last_error='Ineligible, disabled, expired or missing consent'
 WHERE id=? AND channel='WHATSAPP' AND status='PENDING' AND scheduled_at<=NOW()`,
        [id],
      );
      await db.commit();
      return null;
    }
    if (!(await reserveWhatsAppMessage(db, Number(row.business_id), attempt, messageType))) {
      // Keep eligible work available after an administrator adds credits, without
      // spinning on exhausted businesses or consuming an API retry.
      await db.execute(
        `UPDATE appointment_reminders SET scheduled_at=DATE_ADD(NOW(),INTERVAL 15 MINUTE),
          last_error='WhatsApp monthly allowance exhausted'
          WHERE id=? AND channel='WHATSAPP' AND status='PENDING' AND scheduled_at<=NOW()`,
        [id],
      );
      await db.commit();
      return "QUOTA_LIMITED" as const;
    }
    const [update] = await db.execute<ResultSetHeader>(
      `UPDATE appointment_reminders SET status='SENDING',
 attempt_count=?,wa_attempt=?,wa_claimed_at=NOW(),last_error=NULL
 WHERE id=? AND channel='WHATSAPP' AND status='PENDING' AND scheduled_at<=NOW()`,
      [count, attempt, id],
    );
    if (update.affectedRows !== 1) {
      await db.rollback();
      return null;
    }
    await db.commit();
    return { attempt, count, phone, row };
  } catch (e) {
    await db.rollback();
    throw e;
  } finally {
    db.release();
  }
}

// A signed callback may already have reconciled this attempt before fetch returns.
async function finish(attempt: string, count: number, result: Result) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const where =
      " WHERE wa_attempt=? AND status='SENDING' AND channel='WHATSAPP'";
    if (result.kind === "accepted") {
      await db.execute(
        "UPDATE appointment_reminders SET provider_message_id=?" + where,
        [result.id, attempt],
      );
    } else if (result.kind === "retry" && count < 3) {
      await db.execute(
        "UPDATE appointment_reminders SET status='PENDING',scheduled_at=DATE_ADD(NOW(),INTERVAL ? MINUTE),last_error=?,wa_attempt=NULL" + where,
        [count === 1 ? 5 : 15, result.reason, attempt],
      );
    } else {
      // Ambiguous failures remain reserved until a callback or reconciliation.
      await db.execute(
        "UPDATE appointment_reminders SET status=?,last_error=?" + where,
        [result.kind === "unknown" ? "SENDING" : "FAILED", result.reason, attempt],
      );
    }
    await finishWhatsAppMessage(db, attempt,
      result.kind === "retry" && count >= 3 ? { kind: "failed", reason: result.reason } : result);
    await db.commit();
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
}

export async function POST(request: Request) {
  const expected = Buffer.from(process.env.REMINDER_CRON_SECRET ?? "");
  const supplied = Buffer.from(request.headers.get("x-cron-secret") ?? "");
  if (
    expected.length < 32 ||
    expected.length !== supplied.length ||
    !timingSafeEqual(expected, supplied)
  )
    return new Response(null, { status: 401 });
  const configs = { REMINDER: senderConfig("REMINDER"), CONFIRMATION: senderConfig("CONFIRMATION") };
  const types = (Object.keys(configs) as WhatsAppMessageType[]).filter(type => configs[type] !== null);
  if (!types.length)
    return Response.json(
      { message: "Sending disabled or configuration incomplete" },
      { status: 503 },
    );
  try {
    const [due] = await pool.query<
      RowDataPacket[]
    >(`SELECT CAST(id AS CHAR) AS reminder_id,message_type FROM appointment_reminders
 WHERE channel='WHATSAPP' AND status='PENDING' AND scheduled_at<=NOW()
 AND message_type IN (${types.map(() => '?').join(',')})
 ORDER BY scheduled_at,id LIMIT 20`,types);
    const totals = {
      accepted: 0,
      skipped: 0,
      quotaLimited: 0,
      retrying: 0,
      failed: 0,
      unknown: 0,
    };
    for (const item of due) {
      const messageType = item.message_type as WhatsAppMessageType;
      if (!types.includes(messageType)) continue;
      const config = configs[messageType];
      if (!config) continue;
      const job = await claim(item.reminder_id, messageType);
      if (job === "QUOTA_LIMITED") {
        totals.quotaLimited++;
        continue;
      }
      if (!job) {
        totals.skipped++;
        continue;
      }
      const { attempt, count, phone, row } = job;
      const result = await sendWhatsAppMessage(config, phone, attempt, [
        row.first_name,
        row.name,
        row.services,
        row.day_label,
        row.time_label,
      ]);
      await finish(attempt, count, result);
      if (result.kind === "retry") {
        if (count < 3) totals.retrying++;
        else totals.failed++;
      } else totals[result.kind]++;
    }
    return Response.json(totals);
  } catch {
    return Response.json(
      { message: "WhatsApp message processing failed" },
      { status: 500 },
    );
  }
}

