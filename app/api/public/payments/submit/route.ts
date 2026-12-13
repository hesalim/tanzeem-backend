import { createHash } from "node:crypto";
import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { NextResponse } from "next/server";
import pool from "@/lib/db";

const corsHeaders = {
  "Access-Control-Allow-Origin": "http://127.0.0.1:5500",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Booking-Token",
  "Cache-Control": "no-store",
};

type PaymentRow = RowDataPacket & {
  id: number;
  payment_status: string;
  appointment_status: string;
  reservation_expires_at: Date | string | null;
  reservation_active: number;
};

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders,
  });
}

export async function POST(request: Request) {
  const connection = await pool.getConnection();

  try {
    const bookingToken = request.headers.get("X-Booking-Token");

    if (!bookingToken || !/^[a-f0-9]{64}$/i.test(bookingToken)) {
      return NextResponse.json(
        { message: "Invalid or missing booking token" },
        { status: 401, headers: corsHeaders },
      );
    }

    const body = await request.json();

    const { senderName, senderPhone, transactionReference } = body;

    if (
      typeof senderName !== "string" ||
      !senderName.trim() ||
      senderName.trim().length > 150 ||
      typeof transactionReference !== "string" ||
      !transactionReference.trim() ||
      transactionReference.trim().length > 150 ||
      (senderPhone != null &&
        (typeof senderPhone !== "string" || senderPhone.trim().length > 30))
    ) {
      return NextResponse.json(
        {
          message: "Sender name and transaction reference are required",
        },
        { status: 400, headers: corsHeaders },
      );
    }

    const tokenHash = createHash("sha256").update(bookingToken).digest("hex");

    await connection.beginTransaction();

    const [paymentRows] = await connection.query<PaymentRow[]>(
      `
        SELECT
          p.id,
          p.status AS payment_status,
          a.status AS appointment_status,
          a.reservation_expires_at,
          (
            a.reservation_expires_at IS NOT NULL
            AND a.reservation_expires_at > NOW()
          ) AS reservation_active
        FROM payments p
        INNER JOIN appointments a
          ON a.id = p.appointment_id
          AND a.business_id = p.business_id
        WHERE p.submission_token_hash = ?
        LIMIT 1
        FOR UPDATE
      `,
      [tokenHash],
    );

    if (paymentRows.length === 0) {
      await connection.rollback();

      return NextResponse.json(
        { message: "Invalid booking token" },
        { status: 404, headers: corsHeaders },
      );
    }

    const payment = paymentRows[0];

    if (
      payment.payment_status !== "PENDING" ||
      payment.appointment_status !== "PENDING_DEPOSIT"
    ) {
      await connection.rollback();

      return NextResponse.json(
        { message: "This payment can no longer be submitted" },
        { status: 409, headers: corsHeaders },
      );
    }

    if (!payment.reservation_active) {
      await connection.rollback();

      return NextResponse.json(
        { message: "The booking reservation has expired" },
        { status: 410, headers: corsHeaders },
      );
    }

    const [submissionResult] = await connection.execute<ResultSetHeader>(
      `
          INSERT INTO payment_submissions (
            payment_id,
            sender_name,
            sender_phone,
            transaction_reference,
            receipt_url,
            status
          )
          VALUES (?, ?, ?, ?, NULL, 'PENDING')
        `,
      [
        payment.id,
        senderName.trim(),
        senderPhone?.trim() || null,
        transactionReference.trim(),
      ],
    );

    const [updateResult] = await connection.execute<ResultSetHeader>(
      `
          UPDATE payments
          SET
            status = 'SUBMITTED',
            transaction_reference = ?
          WHERE id = ?
            AND status = 'PENDING'
        `,
      [transactionReference.trim(), payment.id],
    );

    if (updateResult.affectedRows !== 1) {
      throw new Error("PAYMENT_UPDATE_FAILED");
    }
    const [reservationUpdate] = await connection.execute<ResultSetHeader>(
      `
      UPDATE appointments
      SET reservation_expires_at =
        DATE_ADD(NOW(), INTERVAL 24 HOUR)
      WHERE id = (
        SELECT appointment_id
        FROM payments
        WHERE id = ?
      )
        AND business_id = (
          SELECT business_id
          FROM payments
          WHERE id = ?
        )
        AND status = 'PENDING_DEPOSIT'
        AND reservation_expires_at > NOW()
    `,
      [payment.id, payment.id],
    );

    if (reservationUpdate.affectedRows !== 1) {
      throw new Error("RESERVATION_EXTENSION_FAILED");
    }
    await connection.commit();

    return NextResponse.json(
      {
        message: "Payment submitted successfully",
        submissionId: submissionResult.insertId,
        paymentStatus: "SUBMITTED",
        appointmentStatus: "PENDING_DEPOSIT",
      },
      {
        status: 201,
        headers: corsHeaders,
      },
    );
  } catch (error) {
    try {
      await connection.rollback();
    } catch {}

    console.error("PAYMENT SUBMISSION ERROR:", error);

    return NextResponse.json(
      { message: "Failed to submit payment information" },
      { status: 500, headers: corsHeaders },
    );
  } finally {
    connection.release();
  }
}
