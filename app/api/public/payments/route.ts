import type { RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";
import { getAuthUser, requireActiveUser, requireOwner } from "@/lib/auth";
import pool from "@/lib/db";
import { expirePendingReservations } from "@/lib/booking/expirePendingReservations";

export async function GET(request: Request) {
  try {
    const auth = await getAuthUser(request);

    await requireActiveUser(auth);
    requireOwner(auth);

    if (auth.businessId == null) {
      return NextResponse.json(
        { message: "Business setup is required" },
        { status: 403 },
      );
    }
    await expirePendingReservations(auth.businessId);
    const [rows] = await pool.query<RowDataPacket[]>(
      `
        SELECT
          ps.id AS submission_id,
          ps.payment_id,
          ps.sender_name,
          ps.sender_phone,
          ps.transaction_reference,
          ps.status AS submission_status,
          ps.created_at AS submitted_at,

          p.amount,
          p.currency,
          p.method,
          p.status AS payment_status,

          a.id AS appointment_id,
          a.start_at,
          a.end_at,
          a.total_price,
          a.deposit_required,
          a.reservation_expires_at,

          c.first_name AS customer_first_name,
          c.last_name AS customer_last_name,
          c.phone AS customer_phone

        FROM payment_submissions ps

        INNER JOIN payments p
          ON p.id = ps.payment_id

        INNER JOIN appointments a
          ON a.id = p.appointment_id
          AND a.business_id = p.business_id

        INNER JOIN customers c
          ON c.id = a.customer_id

        WHERE p.business_id = ?
          AND ps.status = 'PENDING'
          AND p.status = 'SUBMITTED'
          AND a.status = 'PENDING_DEPOSIT'

        ORDER BY ps.created_at DESC
      `,
      [auth.businessId],
    );

    return NextResponse.json(rows);
  } catch (error: any) {
    if (error.message === "UNAUTHORIZED") {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    if (error.message === "FORBIDDEN") {
      return NextResponse.json(
        { message: "Owner access required" },
        { status: 403 },
      );
    }

    if (error.message === "ACCOUNT_INACTIVE") {
      return NextResponse.json(
        { message: "This account is inactive" },
        { status: 403 },
      );
    }

    console.error("GET pending payments error:", error);

    return NextResponse.json(
      { message: "Failed to load pending payments" },
      { status: 500 },
    );
  }
}
