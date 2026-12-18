import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import bcrypt from "bcryptjs";
import pool from "@/lib/db";
import { adminErrorResponse, requireAdmin } from "@/lib/adminAuth";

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
          b.subscription_expires_at,
          b.is_active,
          b.created_at,
          (SELECT COUNT(*) FROM staff s WHERE s.business_id = b.id AND s.is_active = TRUE AND s.is_owner = FALSE) AS staff_count,
          (SELECT COUNT(*) FROM users u WHERE u.business_id = b.id AND u.is_active = TRUE) AS active_user_count,
          (SELECT CONCAT(u.first_name, ' ', COALESCE(u.last_name, '')) FROM users u WHERE u.business_id = b.id AND u.role = 'OWNER' ORDER BY u.id LIMIT 1) AS owner_name,
          (SELECT u.email FROM users u WHERE u.business_id = b.id AND u.role = 'OWNER' ORDER BY u.id LIMIT 1) AS owner_email,
          (SELECT u.id FROM users u WHERE u.business_id = b.id AND u.role = 'OWNER' ORDER BY u.id LIMIT 1) AS owner_user_id
        FROM businesses b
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
    await requireAdmin(request);
    const body = await request.json();

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const businessType = typeof body.businessType === "string" ? body.businessType.trim() : "";
    const ownerFirstName = typeof body.ownerFirstName === "string" ? body.ownerFirstName.trim() : "";
    const ownerLastName = typeof body.ownerLastName === "string" ? body.ownerLastName.trim() : "";
    const ownerEmail = typeof body.ownerEmail === "string" ? body.ownerEmail.trim().toLowerCase() : "";
    const ownerPhone = typeof body.ownerPhone === "string" ? body.ownerPhone.trim() : "";
    const password = typeof body.initialPassword === "string" ? body.initialPassword : "";
    const maxStaff = Number(body.maxStaff ?? 5);
    const expiresAt = typeof body.expiresAt === "string" ? body.expiresAt.trim() : "";

    if (!name || !businessType || !ownerFirstName || !ownerEmail || password.length < 10 || !/^\\d{4}-\\d{2}-\\d{2}$/.test(expiresAt) || !Number.isInteger(maxStaff) || maxStaff < 0 || maxStaff > 500) {
      return NextResponse.json(
        { message: "Business name, type, owner name, owner email and a password of at least 10 characters are required" },
        { status: 400 },
      );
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
          business_type, is_team_business, max_staff, is_active
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, TRUE)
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
      ],
    );

    const businessId = Number(businessResult.insertId);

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
