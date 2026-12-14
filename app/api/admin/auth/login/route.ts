import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import pool from "@/lib/db";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const configuredEmail = process.env.TANZEEM_ADMIN_EMAIL?.trim().toLowerCase();
    const jwtSecret = process.env.JWT_SECRET;

    if (!configuredEmail || !jwtSecret) {
      return NextResponse.json(
        { message: "Admin access has not been configured" },
        { status: 503 },
      );
    }

    if (!email || !password) {
      return NextResponse.json(
        { message: "Email and password are required" },
        { status: 400 },
      );
    }

    if (email !== configuredEmail) {
      return NextResponse.json(
        { message: "Invalid administrator credentials" },
        { status: 401 },
      );
    }

    const [rows]: any = await pool.query(
      `
        SELECT id, first_name, last_name, email, password_hash
        FROM users
        WHERE email = ?
          AND role = 'SUPER_ADMIN'
          AND business_id IS NULL
          AND is_active = TRUE
        LIMIT 1
      `,
      [email],
    );

    const admin = rows[0];
    if (!admin || !(await bcrypt.compare(password, admin.password_hash))) {
      return NextResponse.json(
        { message: "Invalid administrator credentials" },
        { status: 401 },
      );
    }

    const token = jwt.sign(
      { userId: Number(admin.id), role: "SUPER_ADMIN" },
      jwtSecret,
      { expiresIn: "8h" },
    );

    const response = NextResponse.json({
      message: "Administrator signed in",
      admin: {
        id: Number(admin.id),
        firstName: admin.first_name,
        lastName: admin.last_name,
        email: admin.email,
      },
    });

    response.cookies.set("tanzeem_admin_session", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/",
      maxAge: 8 * 60 * 60,
    });

    return response;
  } catch (error) {
    console.error("ADMIN LOGIN ERROR:", error);
    return NextResponse.json(
      { message: "Unable to sign in" },
      { status: 500 },
    );
  }
}
