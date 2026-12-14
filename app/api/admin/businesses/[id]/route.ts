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
