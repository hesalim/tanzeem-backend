import { NextResponse } from "next/server";

import pool from "@/lib/db";

import { hashRefreshToken } from "@/lib/tokens";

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
        { status: 400 },
      );
    }

    const refreshTokenHash = hashRefreshToken(refreshToken);

    await pool.query(
      `
      UPDATE auth_sessions
      SET revoked_at = NOW()
      WHERE refresh_token_hash = ?
        AND revoked_at IS NULL
      `,
      [refreshTokenHash],
    );

    return NextResponse.json({
      message: "Logged out successfully",
    });
  } catch (error: unknown) {
    console.error("LOGOUT error:", error);

    return NextResponse.json({ message: "Failed to log out" }, { status: 500 });
  }
}
