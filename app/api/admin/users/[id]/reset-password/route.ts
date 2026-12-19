import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import pool from "@/lib/db";
import { adminErrorResponse, requireAdmin } from "@/lib/adminAuth";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdmin(request);
    const { id } = await params;
    const userId = Number(id);

    if (!Number.isInteger(userId) || userId <= 0) {
      return NextResponse.json({ message: "Invalid user ID" }, { status: 400 });
    }

    const [users] = await pool.query<RowDataPacket[]>(
      `
        SELECT id, business_id, role, is_active
        FROM users
        WHERE id = ?
          AND role IN ('OWNER', 'STAFF')
        LIMIT 1
      `,
      [userId],
    );

    if (users.length === 0) {
      return NextResponse.json({ message: "Business user not found" }, { status: 404 });
    }

    const user = users[0];
    if (!user.is_active) {
      return NextResponse.json({ message: "Cannot reset the password of an inactive account" }, { status: 409 });
    }

    const temporaryPassword = randomBytes(18).toString("base64url");
    const passwordHash = await bcrypt.hash(temporaryPassword, 12);

    const [result] = await pool.execute<ResultSetHeader>(
      `
        UPDATE users
        SET password_hash = ?,
            token_version = token_version + 1,
            updated_at = NOW()
        WHERE id = ?
          AND role IN ('OWNER', 'STAFF')
      `,
      [passwordHash, userId],
    );

    if (result.affectedRows !== 1) {
      return NextResponse.json({ message: "Password reset failed" }, { status: 409 });
    }

    return NextResponse.json({
      message: "Password reset successfully. Copy the temporary password now; it will not be shown again.",
      temporaryPassword,
    });
  } catch (error) {
    const mapped = adminErrorResponse(error);
    if (mapped) return mapped;
    console.error("ADMIN PASSWORD RESET ERROR:", error);
    return NextResponse.json({ message: "Failed to reset password" }, { status: 500 });
  }
}
