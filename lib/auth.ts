import jwt from "jsonwebtoken";
import pool from "@/lib/db";
import { receptionistMayAccess } from "@/lib/permissions";
export type AuthUser = {
  userId: number;
  businessId: number | null;
  staffId: number | null;
  role: string;
  tokenVersion?: number;
};

export function getAuthUser(request: Request): AuthUser {
  const authorization = request.headers.get("authorization");
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw new Error("UNAUTHORIZED");
  }
  const token = authorization.substring(7);
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET_NOT_CONFIGURED");
  let auth: AuthUser;
  try {
    auth = jwt.verify(token, secret, {algorithms:["HS256"]}) as AuthUser;
  } catch {
    throw new Error("UNAUTHORIZED");
  }
  if (!Number.isSafeInteger(auth.userId) || auth.userId <= 0 ||
      !["OWNER","STAFF","RECEPTIONIST"].includes(auth.role) ||
      (auth.businessId !== null && (!Number.isSafeInteger(auth.businessId) || auth.businessId <= 0)) ||
      (auth.staffId !== null && (!Number.isSafeInteger(auth.staffId) || auth.staffId <= 0)) ||
      (auth.role === "RECEPTIONIST" && (auth.businessId === null || auth.staffId !== null))) {
    throw new Error("UNAUTHORIZED");
  }
  if (auth.role === "RECEPTIONIST" && !receptionistMayAccess(request.method,new URL(request.url).pathname)) {
    throw new Error("FORBIDDEN");
  }
  return auth;
}

export function requireOwner(auth: AuthUser) {
  if (auth.role !== "OWNER") throw new Error("FORBIDDEN");
}

export async function requireActiveUser(auth: AuthUser) {
  const [rows]: any = await pool.query(
    `
      SELECT id, is_active, token_version, role, business_id
      FROM users
      WHERE id = ? AND is_active = TRUE
      LIMIT 1
    `,
    [auth.userId],
  );

  if (rows.length === 0) throw new Error("ACCOUNT_INACTIVE");
  const current=rows[0];
  if (Number(auth.tokenVersion ?? 0) !== Number(current.token_version ?? 0) ||
      current.role !== auth.role ||
      (current.business_id == null ? null : Number(current.business_id)) !== auth.businessId) {
    throw new Error("UNAUTHORIZED");
  }

  if (auth.businessId != null) {
    const [businessRows]: any = await pool.query(
      `
        SELECT id
        FROM businesses
        WHERE id = ? AND is_active = TRUE
          AND (subscription_expires_at IS NULL OR subscription_expires_at > NOW())
        LIMIT 1
      `,
      [auth.businessId],
    );
    if (businessRows.length === 0) throw new Error("ACCOUNT_INACTIVE");
  }

  if (auth.role === "STAFF") {
    if (auth.staffId == null) throw new Error("STAFF_ACCOUNT_NOT_LINKED");
    const [staffRows]: any = await pool.query(
      `
        SELECT id
        FROM staff
        WHERE id = ? AND user_id = ? AND business_id = ? AND is_active = TRUE
        LIMIT 1
      `,
      [auth.staffId, auth.userId, auth.businessId],
    );
    if (staffRows.length === 0) throw new Error("ACCOUNT_INACTIVE");
  }
}

