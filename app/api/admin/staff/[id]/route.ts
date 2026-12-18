import { NextResponse } from "next/server";
import type { ResultSetHeader } from "mysql2/promise";
import pool from "@/lib/db";
import { adminErrorResponse, requireAdmin } from "@/lib/adminAuth";
import { lockBusinessAndCheckStaffCapacity } from "@/lib/staffLimits";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const connection = await pool.getConnection();

  try {
    await requireAdmin(request);
    const { id } = await params;
    const staffId = Number(id);

    if (!Number.isInteger(staffId) || staffId <= 0) {
      return NextResponse.json({ message: "Invalid staff ID" }, { status: 400 });
    }

    const body = await request.json();
    await connection.beginTransaction();

    const [rows]: any = await connection.query(
      "SELECT id, business_id, user_id, is_owner, is_active FROM staff WHERE id = ? LIMIT 1",
      [staffId],
    );

    if (!rows.length) {
      await connection.rollback();
      return NextResponse.json({ message: "Staff member not found" }, { status: 404 });
    }

    const staff = rows[0];
    if (body.isActive === true && !Boolean(staff.is_active) && !Boolean(staff.is_owner)) {
      const capacity = await lockBusinessAndCheckStaffCapacity(connection, Number(staff.business_id));
      if (!capacity.hasCapacity) {
        await connection.rollback();
        return NextResponse.json(
          { message: `This business has reached its staff limit (${capacity.activeStaff}/${capacity.maxStaff}). Increase the allowance before reactivating this employee.`, staffLimit: capacity.maxStaff, activeStaff: capacity.activeStaff },
          { status: 409 },
        );
      }
    }
    if (staff.is_owner && body.isActive === false) {
      await connection.rollback();
      return NextResponse.json({ message: "Deactivate the business instead of deactivating its owner record" }, { status: 400 });
    }

    const fields: string[] = [];
    const values: unknown[] = [];
    const textFields: Record<string, string> = {
      firstName: "first_name",
      lastName: "last_name",
      phone: "phone",
      email: "email",
    };

    for (const [key, column] of Object.entries(textFields)) {
      if (Object.prototype.hasOwnProperty.call(body, key)) {
        const value = body[key];
        if (key === "firstName" && (typeof value !== "string" || !value.trim())) {
          await connection.rollback();
          return NextResponse.json({ message: "First name cannot be empty" }, { status: 400 });
        }
        fields.push(`${column} = ?`);
        values.push(typeof value === "string" && value.trim() ? value.trim() : null);
      }
    }

    if (typeof body.isActive === "boolean") {
      fields.push("is_active = ?");
      values.push(body.isActive);
    }

    if (fields.length) {
      values.push(staffId);
      await connection.execute<ResultSetHeader>(
        `UPDATE staff SET ${fields.join(", ")}, updated_at = NOW() WHERE id = ?`,
        values,
      );
    }

    if (staff.user_id != null) {
      const userFields: string[] = [];
      const userValues: unknown[] = [];
      for (const [key, column] of Object.entries(textFields)) {
        if (Object.prototype.hasOwnProperty.call(body, key)) {
          const value = body[key];
          userFields.push(`${column} = ?`);
          userValues.push(typeof value === "string" && value.trim() ? value.trim() : null);
        }
      }
      if (typeof body.isActive === "boolean") {
        userFields.push("is_active = ?");
        userValues.push(body.isActive);
      }
      if (userFields.length) {
        userValues.push(staff.user_id);
        await connection.execute<ResultSetHeader>(
          `UPDATE users SET ${userFields.join(", ")}, updated_at = NOW() WHERE id = ?`,
          userValues,
        );
      }
    }

    await connection.commit();
    return NextResponse.json({ message: "Staff member updated successfully" });
  } catch (error) {
    try { await connection.rollback(); } catch {}
    const mapped = adminErrorResponse(error);
    if (mapped) return mapped;
    console.error("ADMIN STAFF UPDATE ERROR:", error);
    return NextResponse.json({ message: "Failed to update staff member" }, { status: 500 });
  } finally {
    connection.release();
  }
}
