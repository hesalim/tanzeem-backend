import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import type { ResultSetHeader } from "mysql2/promise";
import {
  generateAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  getRefreshTokenExpiry,
} from "@/lib/tokens";
import pool from "@/lib/db";

export async function POST(request: Request) {
  try {
    const body = await request.json();

    const { email, password } = body;

    if (!email || !password) {
      return NextResponse.json(
        {
          message: "Email and password are required",
        },
        {
          status: 400,
        },
      );
    }

    const [users]: any = await pool.query(
      `
      SELECT
        id,
        business_id,
        first_name,
        last_name,
        email,
        phone,
        password_hash,
        role,
        is_active
      FROM users
      WHERE email = ?
      LIMIT 1
      `,
      [email.trim()],
    );

    if (users.length === 0) {
      return NextResponse.json(
        {
          message: "Invalid email or password",
        },
        {
          status: 401,
        },
      );
    }

    const user = users[0];

    if (!user.is_active) {
      return NextResponse.json(
        {
          message: "This account is inactive",
        },
        {
          status: 403,
        },
      );
    }

    const passwordMatches = await bcrypt.compare(password, user.password_hash);

    if (!passwordMatches) {
      return NextResponse.json(
        {
          message: "Invalid email or password",
        },
        {
          status: 401,
        },
      );
    }

    let staffId = null;

    if (user.business_id != null) {
      const [staffRows]: any = await pool.query(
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
        staffId = staffRows[0].id;
      }
    }

    const refreshToken = generateRefreshToken();

    const refreshTokenHash = hashRefreshToken(refreshToken);

    const expiresAt = getRefreshTokenExpiry();

    const [sessionResult] = await pool.execute<ResultSetHeader>(
      `
  INSERT INTO auth_sessions (
    user_id,
    refresh_token_hash,
    expires_at
  )
  VALUES (?, ?, ?)
  `,
      [user.id, refreshTokenHash, expiresAt],
    );

    const sessionId = Number(sessionResult.insertId);

    const token = generateAccessToken(
      {
        userId: Number(user.id),
        businessId: user.business_id == null ? null : Number(user.business_id),
        staffId: staffId == null ? null : Number(staffId),
        role: user.role,
      },
      sessionId,
    );

    return NextResponse.json({
      message: "Login successful",

      token,

      refreshToken,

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
    console.error("LOGIN error:", error);

    return NextResponse.json(
      {
        message: "Failed to log in",
      },
      {
        status: 500,
      },
    );
  }
}
