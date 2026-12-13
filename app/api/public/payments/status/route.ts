import { createHash } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";
import pool from "@/lib/db";

const corsHeaders = {
  "Access-Control-Allow-Origin": "http://127.0.0.1:5500",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Booking-Token",
  "Cache-Control": "no-store",
};

type PaymentStatusRow = RowDataPacket & {
  payment_id: number;
  payment_status: string;
  appointment_status: string;
  reservation_expires_at: string | null;
  reservation_active: number;
  submission_status: string | null;
  transaction_reference: string | null;
  rejection_reason: string | null;
};

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders,
  });
}

export async function GET(request: Request) {
  try {
    const bookingToken = request.headers.get("X-Booking-Token");

    if (!bookingToken || !/^[a-f0-9]{64}$/i.test(bookingToken)) {
      return NextResponse.json(
        { message: "Invalid or missing booking token" },
        { status: 401, headers: corsHeaders },
      );
    }

    const tokenHash = createHash("sha256").update(bookingToken).digest("hex");

    const [rows] = await pool.query<PaymentStatusRow[]>(
      `
        SELECT
          p.id AS payment_id,
          p.status AS payment_status,
          a.status AS appointment_status,

          DATE_FORMAT(
            a.reservation_expires_at,
            '%Y-%m-%dT%H:%i:%s'
          ) AS reservation_expires_at,

          (
            a.reservation_expires_at IS NOT NULL
            AND a.reservation_expires_at > NOW()
          ) AS reservation_active,

          ps.status AS submission_status,
          ps.transaction_reference,
          ps.rejection_reason

        FROM payments p

        INNER JOIN appointments a
          ON a.id = p.appointment_id
          AND a.business_id = p.business_id

        LEFT JOIN payment_submissions ps
          ON ps.id = (
            SELECT MAX(ps2.id)
            FROM payment_submissions ps2
            WHERE ps2.payment_id = p.id
          )

        WHERE p.submission_token_hash = ?
        LIMIT 1
      `,
      [tokenHash],
    );

    if (rows.length === 0) {
      return NextResponse.json(
        { message: "Payment not found" },
        { status: 404, headers: corsHeaders },
      );
    }

    const payment = rows[0];

    return NextResponse.json(
      {
        paymentId: payment.payment_id,
        paymentStatus: payment.payment_status,
        appointmentStatus: payment.appointment_status,
        submissionStatus: payment.submission_status,
        transactionReference: payment.transaction_reference,
        rejectionReason: payment.rejection_reason,
        reservationExpiresAt: payment.reservation_expires_at,
        reservationExpired: !Boolean(payment.reservation_active),
      },
      { status: 200, headers: corsHeaders },
    );
  } catch (error) {
    console.error("GET payment status error:", error);

    return NextResponse.json(
      { message: "Failed to retrieve payment status" },
      { status: 500, headers: corsHeaders },
    );
  }
}
