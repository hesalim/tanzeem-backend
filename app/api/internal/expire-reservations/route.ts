import { timingSafeEqual } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { expirePendingReservations } from "@/lib/booking/expirePendingReservations";

type BusinessRow = RowDataPacket & {
  business_id: number;
};

export async function POST(request: Request) {
  try {
    const secret = process.env.CRON_SECRET;
    const authorization = request.headers.get("authorization") ?? "";
    const expectedAuthorization = secret ? `Bearer ${secret}` : "";

    if (
      !secret ||
      Buffer.byteLength(authorization) !==
        Buffer.byteLength(expectedAuthorization) ||
      !timingSafeEqual(
        Buffer.from(authorization),
        Buffer.from(expectedAuthorization),
      )
    ) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const [businessRows] = await pool.query<BusinessRow[]>(
      `
        SELECT DISTINCT business_id
        FROM appointments
        WHERE status = 'PENDING_DEPOSIT'
          AND reservation_expires_at IS NOT NULL
          AND reservation_expires_at <= NOW()
      `,
    );

    let expiredAppointments = 0;

    for (const business of businessRows) {
      expiredAppointments += await expirePendingReservations(
        Number(business.business_id),
      );
    }

    return NextResponse.json({
      message: "Reservation expiration completed",
      businessesProcessed: businessRows.length,
      expiredAppointments,
    });
  } catch (error) {
    console.error("RESERVATION EXPIRATION ERROR:", error);

    return NextResponse.json(
      { message: "Failed to expire reservations" },
      { status: 500 },
    );
  }
}
