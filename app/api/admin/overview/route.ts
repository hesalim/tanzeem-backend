import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { adminErrorResponse, requireAdmin } from "@/lib/adminAuth";

export async function GET(request: Request) {
  try {
    await requireAdmin(request);

    const [[businessRows], [staffRows], [userRows], [recentRows]]: any = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*) AS total,
          SUM(is_active = TRUE) AS active,
          SUM(is_active = FALSE) AS inactive
        FROM businesses
      `),
      pool.query(`
        SELECT COUNT(*) AS total
        FROM staff
        WHERE is_active = TRUE AND is_owner = FALSE
      `),
      pool.query(`
        SELECT COUNT(*) AS total
        FROM users
        WHERE business_id IS NOT NULL AND is_active = TRUE
      `),
      pool.query(`
        SELECT COUNT(*) AS total
        FROM businesses
        WHERE created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)
      `),
    ]);

    return NextResponse.json({
      businesses: {
        total: Number(businessRows[0]?.total ?? 0),
        active: Number(businessRows[0]?.active ?? 0),
        inactive: Number(businessRows[0]?.inactive ?? 0),
        newLast30Days: Number(recentRows[0]?.total ?? 0),
      },
      staff: Number(staffRows[0]?.total ?? 0),
      activeUsers: Number(userRows[0]?.total ?? 0),
    });
  } catch (error) {
    const mapped = adminErrorResponse(error);
    if (mapped) return mapped;
    console.error("ADMIN OVERVIEW ERROR:", error);
    return NextResponse.json({ message: "Failed to load dashboard" }, { status: 500 });
  }
}
