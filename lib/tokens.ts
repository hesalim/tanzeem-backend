import jwt from "jsonwebtoken";
import { randomBytes, createHash } from "crypto";

import type { AuthUser } from "@/lib/auth";

export const ACCESS_TOKEN_EXPIRATION = "15m";

export const REFRESH_TOKEN_EXPIRATION_DAYS = 30;

export function generateAccessToken(
  auth: Omit<AuthUser, "sessionId">,
  sessionId: number,
): string {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    throw new Error("JWT_SECRET_NOT_CONFIGURED");
  }

  return jwt.sign(
    {
      userId: auth.userId,
      businessId: auth.businessId,
      staffId: auth.staffId,
      role: auth.role,
      sessionId,
    },
    secret,
    {
      expiresIn: ACCESS_TOKEN_EXPIRATION,
    },
  );
}

export function generateRefreshToken(): string {
  return randomBytes(64).toString("hex");
}

export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function getRefreshTokenExpiry(): Date {
  return new Date(
    Date.now() + REFRESH_TOKEN_EXPIRATION_DAYS * 24 * 60 * 60 * 1000,
  );
}
