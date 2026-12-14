import jwt from "jsonwebtoken";
import pool from "@/lib/db";

export type AdminSession = {
  userId: number;
  role: "SUPER_ADMIN";
};

function readAdminToken(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const match = cookieHeader.match(/(?:^|;\\s*)tanzeem_admin_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

export async function requireAdmin(request: Request) {
  const token = readAdminToken(request);
  const secret = process.env.JWT_SECRET;
  const configuredEmail = process.env.TANZEEM_ADMIN_EMAIL?.trim().toLowerCase();

  if (!token || !secret || !configuredEmail) {
    throw new Error("ADMIN_UNAUTHORIZED");
  }

  let session: AdminSession;
  try {
    session = jwt.verify(token, secret) as AdminSession;
  } catch {
    throw new Error("ADMIN_UNAUTHORIZED");
  }

  if (session.role !== "SUPER_ADMIN" || !Number.isInteger(session.userId)) {
    throw new Error("ADMIN_FORBIDDEN");
  }

  const [rows]: any = await pool.query(
    `
      SELECT id, first_name, last_name, email
      FROM users
      WHERE id = ?
        AND role = 'SUPER_ADMIN'
        AND business_id IS NULL
        AND is_active = TRUE
      LIMIT 1
    `,
    [session.userId],
  );

  const admin = rows[0];
  if (!admin || String(admin.email).trim().toLowerCase() !== configuredEmail) {
    throw new Error("ADMIN_FORBIDDEN");
  }

  return admin as {
    id: number;
    first_name: string;
    last_name: string | null;
    email: string;
  };
}

export function adminErrorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "";

  if (message === "ADMIN_UNAUTHORIZED") {
    return Response.json({ message: "Admin authentication required" }, { status: 401 });
  }

  if (message === "ADMIN_FORBIDDEN") {
    return Response.json({ message: "Platform administrator access required" }, { status: 403 });
  }

  return null;
}
