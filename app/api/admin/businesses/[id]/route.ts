import { NextResponse } from "next/server";
import type { ResultSetHeader } from "mysql2/promise";
import pool from "@/lib/db";
import { countActiveReceptionists, parseReceptionistLimit } from "@/lib/receptionists";
import { adminErrorResponse, requireAdmin } from "@/lib/adminAuth";
import { MAX_WHATSAPP_ALLOWANCE, lockWhatsAppUsageMonth, parseWhatsAppAllowance, recordWhatsAppQuotaAdjustment } from "@/lib/whatsappQuota";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const connection = await pool.getConnection();
  try {
    const admin = await requireAdmin(request);
    const { id } = await params;
    const businessId = Number(id);

    if (!Number.isInteger(businessId) || businessId <= 0) {
      return NextResponse.json({ message: "Invalid business ID" }, { status: 400 });
    }

    const body = await request.json();
    const fields: string[] = [];
    const values: any[] = [];

    const textFields: Record<string, string> = {
      name: "name",
      businessType: "business_type",
      phone: "phone",
      email: "email",
      address: "address",
      description: "description",
    };

    for (const [key, column] of Object.entries(textFields)) {
      if (Object.prototype.hasOwnProperty.call(body, key)) {
        const value = body[key];
        if (key === "name" && (typeof value !== "string" || !value.trim())) {
          return NextResponse.json({ message: "Business name cannot be empty" }, { status: 400 });
        }
        fields.push(`${column} = ?`);
        values.push(typeof value === "string" && value.trim() ? value.trim() : null);
      }
    }

    let maxStaff: number | undefined;
    if (Object.prototype.hasOwnProperty.call(body, "maxStaff")) {
      maxStaff = Number(body.maxStaff);
      if (!Number.isInteger(maxStaff) || maxStaff < 0 || maxStaff > 500) {
        return NextResponse.json({ message: "Staff allowance must be a whole number between 0 and 500" }, { status: 400 });
      }
    }
    const maxReceptionists = "maxReceptionists" in body ? parseReceptionistLimit(body.maxReceptionists) : undefined;
    if (maxReceptionists === null) return Response.json({message:"Receptionist allowance must be 0–100"},{status:400});
    const monthlyLimit = Object.prototype.hasOwnProperty.call(body, "whatsappMonthlyLimit")
      ? parseWhatsAppAllowance(body.whatsappMonthlyLimit) : undefined;
    const topup = Object.prototype.hasOwnProperty.call(body, "whatsappTopup")
      ? parseWhatsAppAllowance(body.whatsappTopup) : 0;
    if (monthlyLimit === null || topup === null) {
      return NextResponse.json({ message: "WhatsApp allowance and extra messages must be whole numbers between 0 and 1,000,000" }, { status: 400 });
    }

    const topupRequestId = typeof body.whatsappTopupRequestId === "string" ? body.whatsappTopupRequestId : "";
    if (topup > 0 && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(topupRequestId)) {
      return NextResponse.json({ message: "A valid request ID is required when adding extra messages" }, { status: 400 });
    }

    if (Object.prototype.hasOwnProperty.call(body, "expiresAt")) {
      const raw = body.expiresAt;
      if (raw !== null && (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(raw))) {
        return NextResponse.json({ message: "Expiration must be a valid date" }, { status: 400 });
      }
      fields.push("subscription_expires_at = ?");
      values.push(raw === null || raw === "" ? null : raw.length === 10 ? raw + " 23:59:59" : raw.replace("T", " ") + ":00");
    }

    if ("bookingQuestionsEnabled" in body && typeof body.bookingQuestionsEnabled !== "boolean") {
      return NextResponse.json({message:"Invalid booking questions setting"},{status:400});
    }
    if (typeof body.bookingQuestionsEnabled === "boolean") {
      // Invalidate a previously loaded public form whenever its access changes.
      fields.push("booking_questions_version = booking_questions_version + IF(booking_questions_enabled <> ?, 1, 0)");
      values.push(body.bookingQuestionsEnabled);
      fields.push("booking_questions_enabled = ?");
      values.push(body.bookingQuestionsEnabled);
    }

    // Invalidate queued work whenever one feature changes. This deliberately
    // avoids locking or rewriting every queued appointment during an admin edit.
    for (const [key,column,version] of [
      ["whatsappRemindersEnabled","whatsapp_reminders_enabled","whatsapp_reminders_version"],
      ["whatsappConfirmationsEnabled","whatsapp_confirmations_enabled","whatsapp_confirmations_version"],
    ] as const) {
      if (!(key in body)) continue;
      if (typeof body[key] !== "boolean") return Response.json({message:"WhatsApp feature settings must be true or false"},{status:400});
      fields.push(`${version} = ${version} + IF(${column} <> ?, 1, 0)`,`${column} = ?`);
      values.push(body[key],body[key]);
    }

    if (typeof body.isActive === "boolean") {
      fields.push("is_active = ?");
      values.push(body.isActive);
    }

    if (!fields.length && maxStaff === undefined && maxReceptionists === undefined && monthlyLimit === undefined && topup === 0) {
      return NextResponse.json({ message: "No changes supplied" }, { status: 400 });
    }

    await connection.beginTransaction();
    const [businessRows]: any = await connection.query(
      "SELECT id,whatsapp_monthly_limit FROM businesses WHERE id = ? LIMIT 1 FOR UPDATE",
      [businessId],
    );
    if (!businessRows.length) {
      await connection.rollback();
      return NextResponse.json({ message: "Business not found" }, { status: 404 });
    }
    if (topup > 0) {
      const [existingTopup]: any = await connection.query(
        "SELECT business_id,amount FROM whatsapp_quota_adjustments WHERE topup_request_id=? FOR UPDATE",
        [topupRequestId],
      );
      if (existingTopup.length) {
        await connection.rollback();
        if (Number(existingTopup[0].business_id) !== businessId || Number(existingTopup[0].amount) !== topup) {
          return NextResponse.json({ message: "This top-up request has already been used. Reload the business before making another adjustment." }, { status: 409 });
        }
        return NextResponse.json({ message: "This allowance adjustment was already applied" });
      }
    }
    if (maxStaff !== undefined) {
      const [countRows]: any = await connection.query(
        "SELECT COUNT(*) AS active_staff_count FROM staff WHERE business_id = ? AND is_owner = FALSE AND is_active = TRUE",
        [businessId],
      );
      const activeStaff = Number(countRows[0]?.active_staff_count ?? 0);
      if (maxStaff < activeStaff) {
        await connection.rollback();
        return NextResponse.json({ message: `This business already has ${activeStaff} active staff members. The allowance cannot be lower than the current active count.` }, { status: 409 });
      }
      fields.push("max_staff = ?");
      values.push(maxStaff);
    }
    if (maxReceptionists !== undefined) {
      const active=await countActiveReceptionists(connection,businessId);
      if(maxReceptionists<active) {
        await connection.rollback();
        return Response.json({message:`Deactivate receptionists first. This business already has ${active} active receptionist accounts.`},{status:409});
      }
      fields.push("max_receptionists = ?");
      values.push(maxReceptionists);
    }
    if (monthlyLimit !== undefined || topup > 0) {
      const previous = Number(businessRows[0].whatsapp_monthly_limit);
      const limit = monthlyLimit ?? previous;
      const usage = await lockWhatsAppUsageMonth(connection, businessId);
      if (limit + usage.topup + topup > MAX_WHATSAPP_ALLOWANCE) {
        await connection.rollback();
        return NextResponse.json({ message: "Combined monthly allowance and extra messages cannot exceed 1,000,000" }, { status: 400 });
      }
      if (limit !== previous) {
        fields.push("whatsapp_monthly_limit = ?");
        values.push(limit);
        await recordWhatsAppQuotaAdjustment(connection, businessId, admin.id, usage.month, "MONTHLY_LIMIT", limit - previous);
      }
      if (topup > 0) {
        await connection.execute(
          "UPDATE whatsapp_usage_months SET topup_messages=topup_messages+? WHERE business_id=? AND month_start=?",
          [topup, businessId, usage.month],
        );
        await recordWhatsAppQuotaAdjustment(connection, businessId, admin.id, usage.month, "TOPUP", topup, topupRequestId);
      }
    }

    if (fields.length) {
      values.push(businessId);
      await connection.execute<ResultSetHeader>(
        `UPDATE businesses SET ${fields.join(", ")}, updated_at = NOW() WHERE id = ?`,
        values,
      );
    }
    await connection.commit();
    return NextResponse.json({ message: "Business updated successfully" });
  } catch (error) {
    try { await connection.rollback(); } catch {}
    const mapped = adminErrorResponse(error);
    if (mapped) return mapped;
    console.error("ADMIN BUSINESS UPDATE ERROR:", error);
    return NextResponse.json({ message: "Failed to update business" }, { status: 500 });
  } finally {
    connection.release();
  }
}

