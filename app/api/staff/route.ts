import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { getAuthUser, requireActiveUser, requireOwner } from "@/lib/auth";
import { lockBusinessAndCheckStaffCapacity } from "@/lib/staffLimits";

export async function GET(request: Request) {
  try {
    const auth = getAuthUser(request);

    await requireActiveUser(auth);
    requireOwner(auth);

    if (auth.businessId == null) {
      return NextResponse.json(
        { message: "Business setup is required" },
        { status: 403 },
      );
    }

    const [rows] = await pool.query(
      `
      SELECT
        id,
        business_id,
        user_id,
        first_name,
        last_name,
        phone,
        email,
        is_owner,
        is_active,
        created_at,
        updated_at
      FROM staff
      WHERE business_id = ?
        AND is_active = TRUE
      ORDER BY is_owner DESC, first_name
      `,
      [auth.businessId],
    );

    return NextResponse.json(rows);
  } catch (error: any) {
    try { await connection.rollback(); } catch {}
    if (error.message === "BUSINESS_NOT_FOUND_OR_INACTIVE") {
      return NextResponse.json({ message: "Business is not available" }, { status: 403 });
    }
    if (error.message === "UNAUTHORIZED") {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    if (error.message === "ACCOUNT_INACTIVE") {
      return NextResponse.json(
        { message: "This account is inactive" },
        { status: 403 },
      );
    }

    if (error.message === "STAFF_ACCOUNT_NOT_LINKED") {
      return NextResponse.json(
        { message: "Staff account is not linked correctly" },
        { status: 403 },
      );
    }

    if (error.message === "FORBIDDEN") {
      return NextResponse.json(
        { message: "Owner access required" },
        { status: 403 },
      );
    }

    console.error("GET staff error:", error);

    return NextResponse.json(
      { message: "Failed to load staff" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const connection = await pool.getConnection();

  try {
    const auth = getAuthUser(request);
    await requireActiveUser(auth);
    requireOwner(auth);

    if (auth.businessId == null) {
      return NextResponse.json({ message: "Business setup is required" }, { status: 403 });
    }

    const body = await request.json();
    const firstName = typeof body.firstName === "string" ? body.firstName.trim() : "";
    const lastName = typeof body.lastName === "string" ? body.lastName.trim() : "";
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    const normalizedEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";

    if (!firstName) {
      return NextResponse.json({ message: "First name is required" }, { status: 400 });
    }
    if (!normalizedEmail) {
      return NextResponse.json({ message: "Email is required for staff login" }, { status: 400 });
    }
    if (!normalizedEmail.endsWith("@tanzeem.com")) {
      return NextResponse.json({ message: "Email must use @tanzeem.com" }, { status: 400 });
    }

    await connection.beginTransaction();
    const capacity = await lockBusinessAndCheckStaffCapacity(connection, auth.businessId);
    if (!capacity.hasCapacity) {
      await connection.rollback();
      return NextResponse.json(
        {
          message: `Your business has reached its staff limit (${capacity.activeStaff}/${capacity.maxStaff}). Please contact Tanzeem to increase your allowance.`,
          staffLimit: capacity.maxStaff,
          activeStaff: capacity.activeStaff,
        },
        { status: 409 },
      );
    }

    const [result]: any = await connection.execute(
      `
        INSERT INTO staff (
          business_id, user_id, first_name, last_name, phone, email, is_owner, is_active
        )
        VALUES (?, NULL, ?, ?, ?, ?, FALSE, TRUE)
      `,
      [auth.businessId, firstName, lastName || null, phone || null, normalizedEmail],
    );

    await connection.commit();
    return NextResponse.json(
      {
        message: "Staff member created successfully",
        staffId: Number(result.insertId),
        staffLimit: capacity.maxStaff,
        activeStaff: capacity.activeStaff + 1,
        availableSeats: capacity.available - 1,
      },
      { status: 201 },
    );
  } catch (error: any) {
    if (error.message === "UNAUTHORIZED") {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    if (error.message === "ACCOUNT_INACTIVE") {
      return NextResponse.json(
        { message: "This account is inactive" },
        { status: 403 },
      );
    }

    if (error.message === "STAFF_ACCOUNT_NOT_LINKED") {
      return NextResponse.json(
        { message: "Staff account is not linked correctly" },
        { status: 403 },
      );
    }

    if (error.message === "FORBIDDEN") {
      return NextResponse.json(
        { message: "Owner access required" },
        { status: 403 },
      );
    }

    console.error("POST staff error:", error);

    return NextResponse.json(
      {
        message: "Failed to create staff member",
      },
      {
        status: 500,
      },
    );
  } finally {
    connection.release();
  }
}}
