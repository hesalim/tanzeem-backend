import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";

import pool from "@/lib/db";

import {
  generateAccessToken,
  generateRefreshToken,
  hashRefreshToken,
} from "@/lib/tokens";

export async function POST(request: Request) {
  try {
    const body = await request.json();

    const { refreshToken } = body;

    if (
      typeof refreshToken !== "string" ||
      !/^[a-f0-9]{128}$/.test(refreshToken)
    ) {
      return NextResponse.json(
        { message: "Invalid refresh token" },
        { status: 401 },
      );
    }

    const refreshTokenHash = hashRefreshToken(refreshToken);

    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      const [sessionRows] = await connection.query<RowDataPacket[]>(
        `
          SELECT
            id,
            user_id
          FROM auth_sessions
          WHERE refresh_token_hash = ?
            AND revoked_at IS NULL
            AND expires_at > NOW()
          FOR UPDATE
          `,
        [refreshTokenHash],
      );

      if (sessionRows.length === 0) {
        await connection.rollback();

        return NextResponse.json(
          { message: "Session expired or invalid" },
          { status: 401 },
        );
      }

      const session = sessionRows[0];

      const [userRows] = await connection.query<RowDataPacket[]>(
        `
          SELECT
            id,
            business_id,
            first_name,
            last_name,
            email,
            phone,
            role,
            is_active
          FROM users
          WHERE id = ?
          LIMIT 1
          `,
        [session.user_id],
      );

      if (userRows.length === 0 || !userRows[0].is_active) {
        await connection.rollback();

        return NextResponse.json(
          { message: "Account is inactive or unavailable" },
          { status: 401 },
        );
      }

      const user = userRows[0];

      let staffId: number | null = null;

      if (user.business_id != null) {
        const [staffRows] = await connection.query<RowDataPacket[]>(
          `
            SELECT id
            FROM staff
            WHERE user_id = ?
              AND business_id = ?
              AND is_active = TRUE
            LIMIT 1
            `,
          [user.id, user.business_id],
        );

        if (staffRows.length > 0) {
          staffId = Number(staffRows[0].id);
        }
      }

      if (user.role === "STAFF" && staffId == null) {
        await connection.rollback();

        return NextResponse.json(
          { message: "Staff account is inactive" },
          { status: 401 },
        );
      }

      const token = generateAccessToken(
        {
          userId: Number(user.id),
          businessId:
            user.business_id == null ? null : Number(user.business_id),
          staffId,
          role: user.role,
        },
        Number(session.id),
      );

      const newRefreshToken = generateRefreshToken();

      const newRefreshTokenHash = hashRefreshToken(newRefreshToken);

      await connection.query(
        `
        UPDATE auth_sessions
        SET refresh_token_hash = ?
        WHERE id = ?
        `,
        [newRefreshTokenHash, session.id],
      );

      await connection.commit();

      return NextResponse.json({
        message: "Session refreshed successfully",

        token,

        refreshToken: newRefreshToken,

        user: {
          id: user.id,
          firstName: user.first_name,
          lastName: user.last_name,
          email: user.email,
          phone: user.phone,
          role: user.role,
          businessId: user.business_id,
          staffId,
        },

        needsBusinessSetup: user.business_id == null,
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error("REFRESH error:", error);

    return NextResponse.json(
      { message: "Failed to refresh session" },
      { status: 500 },
    );
  }
}
