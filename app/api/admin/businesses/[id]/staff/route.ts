import { NextResponse } from "next/server";
import type { ResultSetHeader } from "mysql2/promise";
import bcrypt from "bcryptjs";
import pool from "@/lib/db";
import { adminErrorResponse, requireAdmin } from "@/lib/adminAuth";
import { lockBusinessAndCheckStaffCapacity } from "@/lib/staffLimits";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdmin(request);
    const { id } = await params;
    const businessId = Number(id);

    if (!Number.isInteger(businessId) || businessId <= 0) {
      return NextResponse.json({ message: "Invalid business ID" }, { status: 400 });
    }

    const [rows]: any = await pool.query(
      `
        SELECT
          s.id, s.business_id, s.user_id, s.first_name, s.last_name,
          s.phone, s.email, s.is_owner, s.is_active, s.created_at,
          u.is_active AS account_active
        FROM staff s
        LEFT JOIN users u ON u.id = s.user_id
        WHERE s.business_id = ?
        ORDER BY s.is_owner DESC, s.first_name, s.id
      `,
      [businessId],
    );

    return NextResponse.json(rows);
  } catch (error) {
    const mapped = adminErrorResponse(error);
    if (mapped) return mapped;
    console.error("ADMIN STAFF GET ERROR:", error);
    return NextResponse.json({ message: "Failed to load staff" }, { status: 500 });
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const connection = await pool.getConnection();

  try {
    await requireAdmin(request);
    const { id } = await params;
    const businessId = Number(id);
    const body = await request.json();

    const firstName = typeof body.firstName === "string" ? body.firstName.trim() : "";
    const lastName = typeof body.lastName === "string" ? body.lastName.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";

    if (!Number.isInteger(businessId) || businessId <= 0 || !firstName) {
      return NextResponse.json({ message: "A valid business and staff first name are required" }, { status: 400 });
    }

    if (password && (!email || password.length < 10)) {
      return NextResponse.json({ message: "A staff login requires an email and a password of at least 10 characters" }, { status: 400 });
    }

    if (email && password) {
      const [existing]: any = await connection.query("SELECT id FROM users WHERE email = ? LIMIT 1", [email]);
      if (existing.length) {
        return NextResponse.json({ message: "This email is already used by an account" }, { status: 409 });
      }
    }

    await connection.beginTransaction();

    const [businessRows]: any = await connection.query(
      "SELECT id FROM businesses WHERE id = ? LIMIT 1 FOR UPDATE",
      [businessId],
    );
    if (!businessRows.length) {
      await connection.rollback();
      return NextResponse.json({ message: "Business not found" }, { status: 404 });
    }

    const capacity = await lockBusinessAndCheckStaffCapacity(connection, businessId);
    if (!capacity.hasCapacity) {
      await connection.rollback();
      return NextResponse.json(
        { message: `This business has reached its staff limit (${capacity.activeStaff}/${capacity.maxStaff}). Increase the allowance before adding another employee.`, staffLimit: capacity.maxStaff, activeStaff: capacity.activeStaff },
        { status: 409 },
      );
    }

    let userId: number | null = null;
    if (password) {
      const passwordHash = await bcrypt.hash(password, 12);
      const [userResult] = await connection.execute<ResultSetHeader>(
        `
          INSERT INTO users (business_id, first_name, last_name, email, phone, password_hash, role, is_active)
          VALUES (?, ?, ?, ?, ?, ?, 'STAFF', TRUE)
        `,
        [businessId, firstName, lastName || null, email, phone || null, passwordHash],
      );
      userId = Number(userResult.insertId);
    }

    const [staffResult] = await connection.execute<ResultSetHeader>(
      `
        INSERT INTO staff (business_id, user_id, first_name, last_name, phone, email, is_owner, is_active)
        VALUES (?, ?, ?, ?, ?, ?, FALSE, TRUE)
      `,
      [businessId, userId, firstName, lastName || null, phone || null, email || null],
    );

    await connection.commit();

    return NextResponse.json(
      { message: "Staff member created", staffId: Number(staffResult.insertId), userId },
      { status: 201 },
    );
  } catch (error) {
    try { await connection.rollback(); } catch {}
    const mapped = adminErrorResponse(error);
    if (mapped) return mapped;
    console.error("ADMIN STAFF CREATE ERROR:", error);
    return NextResponse.json({ message: "Failed to create staff member" }, { status: 500 });
  } finally {
    connection.release();
  }
}
