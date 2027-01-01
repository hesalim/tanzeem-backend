import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import bcrypt from "bcryptjs";
import { parseReceptionistLimit } from "@/lib/receptionists";
import pool from "@/lib/db";
import { adminErrorResponse, requireAdmin } from "@/lib/adminAuth";
import { lockWhatsAppUsageMonth, parseWhatsAppAllowance, recordWhatsAppQuotaAdjustment } from "@/lib/whatsappQuota";

export async function GET(request: Request) {
  try {
    await requireAdmin(request);

    const [rows] = await pool.query<RowDataPacket[]>(
      `
        SELECT
          b.id,
          b.name,
          b.phone,
          b.email,
          b.address,
          b.description,
          b.business_type,
          b.is_team_business,
          b.max_staff,
          b.max_receptionists,
          (SELECT COUNT(*) FROM users r WHERE r.business_id=b.id AND r.role='RECEPTIONIST' AND r.is_active=TRUE) AS receptionist_count,
          b.whatsapp_monthly_limit,
          b.whatsapp_reminders_enabled,
          b.whatsapp_confirmations_enabled,
          b.booking_questions_enabled,
          DATE_FORMAT(UTC_DATE(),'%Y-%m-01') AS whatsapp_month_start,
          COALESCE(q.topup_messages,0) AS whatsapp_topup_messages,
          COALESCE(q.consumed_messages,0) AS whatsapp_consumed_messages,
          COALESCE(m.sent_count,0) AS whatsapp_sent_messages,
          COALESCE(m.delivered_count,0) AS whatsapp_delivered_messages,
          COALESCE(m.pending_count,0) AS whatsapp_pending_messages,
          COALESCE(m.failed_count,0) AS whatsapp_failed_messages,
          COALESCE(m.reminder_count,0) AS whatsapp_reminder_messages,
          COALESCE(m.confirmation_count,0) AS whatsapp_confirmation_messages,
          COALESCE(m.reminder_sent,0) AS whatsapp_reminder_sent_messages,
          COALESCE(m.confirmation_sent,0) AS whatsapp_confirmation_sent_messages,
          b.subscription_expires_at,
          b.is_active,
          b.created_at,
          (SELECT COUNT(*) FROM staff s WHERE s.business_id = b.id AND s.is_active = TRUE AND s.is_owner = FALSE) AS staff_count,
          (SELECT COUNT(*) FROM users u WHERE u.business_id = b.id AND u.is_active = TRUE) AS active_user_count,
          (SELECT CONCAT(u.first_name, ' ', COALESCE(u.last_name, '')) FROM users u WHERE u.business_id = b.id AND u.role = 'OWNER' ORDER BY u.id LIMIT 1) AS owner_name,
          (SELECT u.email FROM users u WHERE u.business_id = b.id AND u.role = 'OWNER' ORDER BY u.id LIMIT 1) AS owner_email,
          (SELECT u.id FROM users u WHERE u.business_id = b.id AND u.role = 'OWNER' ORDER BY u.id LIMIT 1) AS owner_user_id
        FROM businesses b
        LEFT JOIN whatsapp_usage_months q ON q.business_id=b.id
          AND q.month_start=DATE_FORMAT(UTC_DATE(),'%Y-%m-01')
        LEFT JOIN (
          SELECT business_id,
            SUM(status IN ('SENT','DELIVERED','READ')) AS sent_count,
            SUM(status IN ('DELIVERED','READ')) AS delivered_count,
            SUM(status IN ('RESERVED','ACCEPTED','UNKNOWN')) AS pending_count,
            SUM(status='FAILED') AS failed_count,
            SUM(message_type='REMINDER' AND quota_held=1) AS reminder_count,
            SUM(message_type='CONFIRMATION' AND quota_held=1) AS confirmation_count,
            SUM(message_type='REMINDER' AND status IN ('SENT','DELIVERED','READ')) AS reminder_sent,
            SUM(message_type='CONFIRMATION' AND status IN ('SENT','DELIVERED','READ')) AS confirmation_sent
          FROM whatsapp_message_attempts
          WHERE month_start=DATE_FORMAT(UTC_DATE(),'%Y-%m-01') GROUP BY business_id
        ) m ON m.business_id=b.id
        ORDER BY b.created_at DESC, b.id DESC
      `,
    );

    return NextResponse.json(rows);
  } catch (error) {
    const mapped = adminErrorResponse(error);
    if (mapped) return mapped;
    console.error("ADMIN BUSINESSES GET ERROR:", error);
    return NextResponse.json({ message: "Failed to load businesses" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const connection = await pool.getConnection();

  try {
    const admin = await requireAdmin(request);
    const body = await request.json();

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const businessType = typeof body.businessType === "string" ? body.businessType.trim() : "";
    const ownerFirstName = typeof body.ownerFirstName === "string" ? body.ownerFirstName.trim() : "";
    const ownerLastName = typeof body.ownerLastName === "string" ? body.ownerLastName.trim() : "";
    const ownerEmail = typeof body.ownerEmail === "string" ? body.ownerEmail.trim().toLowerCase() : "";
    const ownerPhone = typeof body.ownerPhone === "string" ? body.ownerPhone.trim() : "";
    const password = typeof body.initialPassword === "string" ? body.initialPassword : "";
    const maxStaff = Number(body.maxStaff ?? 5);
    const maxReceptionists = parseReceptionistLimit(body.maxReceptionists ?? 0);
    if (maxReceptionists === null) return Response.json({message:"Receptionist allowance must be 0–100"},{status:400});
    const whatsappMonthlyLimit = parseWhatsAppAllowance(body.whatsappMonthlyLimit ?? 0);
    for (const key of ["whatsappRemindersEnabled","whatsappConfirmationsEnabled"] as const) {
      if (key in body && typeof body[key] !== "boolean") return Response.json({message:"WhatsApp feature settings must be true or false"},{status:400});
    }
    const whatsappRemindersEnabled = body.whatsappRemindersEnabled === true;
    const whatsappConfirmationsEnabled = body.whatsappConfirmationsEnabled === true;
    const bookingQuestionsEnabled = body.bookingQuestionsEnabled === true || body.bookingQuestionsEnabled === "true";
    const expiresAt = typeof body.expiresAt === "string" ? body.expiresAt.trim() : "";

    if (!name || !businessType || !ownerFirstName || !ownerEmail || password.length < 10 || !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt) || !Number.isInteger(maxStaff) || maxStaff < 0 || maxStaff > 500) {
      return NextResponse.json(
        { message: "Business name, type, owner name, owner email and a password of at least 10 characters are required" },
        { status: 400 },
      );
    }

    if (whatsappMonthlyLimit === null) {
      return NextResponse.json({ message: "WhatsApp monthly allowance must be a whole number between 0 and 1,000,000" }, { status: 400 });
    }
    const [existing]: any = await connection.query(
      "SELECT id FROM users WHERE email = ? LIMIT 1",
      [ownerEmail],
    );
    if (existing.length) {
      return NextResponse.json({ message: "An account already uses this owner email" }, { status: 409 });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await connection.beginTransaction();

    const [businessResult] = await connection.execute<ResultSetHeader>(
      `
        INSERT INTO businesses (
          name, phone, email, address, description,
          business_type, is_team_business, max_staff, subscription_expires_at, whatsapp_monthly_limit, booking_questions_enabled, max_receptionists, whatsapp_reminders_enabled, whatsapp_confirmations_enabled, is_active
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE)
      `,
      [
        name,
        body.businessPhone?.trim() || null,
        body.businessEmail?.trim().toLowerCase() || null,
        body.address?.trim() || null,
        body.description?.trim() || null,
        businessType,
        body.isTeamBusiness === "true" || body.isTeamBusiness === true,
        maxStaff,
        expiresAt + " 23:59:59",
        whatsappMonthlyLimit,
        bookingQuestionsEnabled,
        maxReceptionists,
        whatsappRemindersEnabled,
        whatsappConfirmationsEnabled,
      ],
    );

    const businessId = Number(businessResult.insertId);
    const usage = await lockWhatsAppUsageMonth(connection, businessId);
    await recordWhatsAppQuotaAdjustment(connection, businessId, admin.id, usage.month, "MONTHLY_LIMIT", whatsappMonthlyLimit);

    const [ownerResult] = await connection.execute<ResultSetHeader>(
      `
        INSERT INTO users (
          business_id, first_name, last_name, email, phone,
          password_hash, role, is_active
        )
        VALUES (?, ?, ?, ?, ?, ?, 'OWNER', TRUE)
      `,
      [businessId, ownerFirstName, ownerLastName || null, ownerEmail, ownerPhone || null, passwordHash],
    );

    await connection.execute(
      `
        INSERT INTO staff (
          business_id, user_id, first_name, last_name, phone, email, is_owner, is_active
        )
        VALUES (?, ?, ?, ?, ?, ?, TRUE, TRUE)
      `,
      [businessId, ownerResult.insertId, ownerFirstName, ownerLastName || null, ownerPhone || null, ownerEmail],
    );

    await connection.commit();

    return NextResponse.json(
      {
        message: "Business and owner account created",
        businessId,
        ownerUserId: Number(ownerResult.insertId),
      },
      { status: 201 },
    );
  } catch (error) {
    try { await connection.rollback(); } catch {}
    const mapped = adminErrorResponse(error);
    if (mapped) return mapped;
    console.error("ADMIN BUSINESS CREATE ERROR:", error);
    return NextResponse.json({ message: "Failed to create business" }, { status: 500 });
  } finally {
    connection.release();
  }
}

