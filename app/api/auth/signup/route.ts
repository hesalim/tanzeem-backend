import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import type { ResultSetHeader } from "mysql2/promise";

import pool from "@/lib/db";

import {
  generateAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  getRefreshTokenExpiry,
} from "@/lib/tokens";

export async function POST(request: Request) {
  const connection = await pool.getConnection();

  try {
    const body = await request.json();

    const { firstName, lastName, email, phone, password } = body;

    const normalizedEmail = email?.trim().toLowerCase();

    if (!firstName || !normalizedEmail || !password) {
      return NextResponse.json(
        { message: "First name, email and password are required" },
        { status: 400 },
      );
    }

    if (!normalizedEmail.endsWith("@tanzeem.com")) {
      return NextResponse.json(
        { message: "Email must use @tanzeem.com" },
        { status: 400 },
      );
    }

    const passwordHash = await bcrypt.hash(password, 10);

    await connection.beginTransaction();

    const [existingUsers] = await connection.execute(
      `
      SELECT id
      FROM users
      WHERE email = ?
      LIMIT 1
      FOR UPDATE
      `,
      [normalizedEmail],
    );

    if ((existingUsers as any[]).length > 0) {
      await connection.rollback();

      return NextResponse.json(
        { message: "An account with this email already exists" },
        { status: 409 },
      );
    }

    const [userResult] = await connection.execute<ResultSetHeader>(
      `
        INSERT INTO users (
          business_id,
          first_name,
          last_name,
          email,
          phone,
          password_hash,
          role,
          is_active
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `,
      [
        null,
        firstName.trim(),
        lastName?.trim() || null,
        normalizedEmail,
        phone?.trim() || null,
        passwordHash,
        "OWNER",
        true,
      ],
    );

    const userId = Number(userResult.insertId);

    const refreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);
    const expiresAt = getRefreshTokenExpiry();

    const [sessionResult] = await connection.execute<ResultSetHeader>(
      `
        INSERT INTO auth_sessions (
          user_id,
          refresh_token_hash,
          expires_at
        )
        VALUES (?, ?, ?)
        `,
      [userId, refreshTokenHash, expiresAt],
    );

    const sessionId = Number(sessionResult.insertId);

    const token = generateAccessToken(
      {
        userId,
        businessId: null,
        staffId: null,
        role: "OWNER",
      },
      sessionId,
    );

    await connection.commit();

    return NextResponse.json(
      {
        message: "Account created successfully",
        userId,
        token,
        refreshToken,
      },
      { status: 201 },
    );
  } catch (error) {
    try {
      await connection.rollback();
    } catch {}

    console.error("SIGNUP error:", error);

    return NextResponse.json(
      { message: "Failed to create account" },
      { status: 500 },
    );
  } finally {
    connection.release();
  }
}
