import { NextResponse } from "next/server";
import type { ResultSetHeader } from "mysql2/promise";
import pool from "@/lib/db";
import { adminErrorResponse, requireAdmin } from "@/lib/adminAuth";

export async function PATCH(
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

    const body = await request.json();
    const fields: string[] = [];
    const values: unknown[] = [];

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

    if (Object.prototype.hasOwnProperty.call(body, "maxStaff")) {
      const maxStaff = Number(body.maxStaff);
      if (!Number.isInteger(maxStaff) || maxStaff < 0 || maxStaff > 500) {
        return NextResponse.json({ message: "Staff allowance must be a whole number between 0 and 500" }, { status: 400 });
      }
      const [countRows]: any = await pool.query(
        `SELECT COUNT(*) AS active_staff_count FROM staff WHERE business_id = ? AND is_owner = FALSE AND is_active = TRUE`,
        [businessId],
      );
      const activeStaff = Number(countRows[0]?.active_staff_count ?? 0);
      if (maxStaff < activeStaff) {
        return NextResponse.json({ message: `This business already has ${activeStaff} active staff members. The allowance cannot be lower than the current active count.` }, { status: 409 });
      }
      fields.push("max_staff = ?");
      values.push(maxStaff);
    }

    if (typeof body.isActive === "boolean") {
      fields.push("is_active = ?");
      values.push(body.isActive);
    }

    if (!fields.length) {
      return NextResponse.json({ message: "No changes supplied" }, { status: 400 });
    }

    values.push(businessId);
    const [result] = await pool.execute<ResultSetHeader>(
      `UPDATE businesses SET ${fields.join(", ")}, updated_at = NOW() WHERE id = ?`,
      values,
    );

    if (!result.affectedRows) {
      return NextResponse.json({ message: "Business not found" }, { status: 404 });
    }

    return NextResponse.json({ message: "Business updated successfully" });
  } catch (error) {
    const mapped = adminErrorResponse(error);
    if (mapped) return mapped;
    console.error("ADMIN BUSINESS UPDATE ERROR:", error);
    return NextResponse.json({ message: "Failed to update business" }, { status: 500 });
  }
}
