import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { NextResponse } from "next/server";
import { getAuthUser, requireActiveUser, requireOwner } from "@/lib/auth";
import { insertWhatsAppReminder } from "@/lib/booking/reminders";
import { parseNaiveDateTime } from "@/lib/scheduling/time";
import pool from "@/lib/db";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  let connection;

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

    const { id } = await params;
    const submissionId = Number(id);

    if (!Number.isInteger(submissionId) || submissionId <= 0) {
      return NextResponse.json(
        { message: "Invalid payment submission ID" },
        { status: 400 },
      );
    }

    const body = await request.json();
    const { action, rejectionReason } = body;

    if (action !== "APPROVE" && action !== "REJECT") {
      return NextResponse.json(
        { message: "Invalid verification action" },
        { status: 400 },
      );
    }

    if (
      action === "REJECT" &&
      (typeof rejectionReason !== "string" ||
        !rejectionReason.trim() ||
        rejectionReason.trim().length > 1000)
    ) {
      return NextResponse.json(
        { message: "A valid rejection reason is required" },
        { status: 400 },
      );
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [rows] = await connection.query<
      (RowDataPacket & {
        submission_id: number;
        payment_id: number;
        submission_status: string;
        appointment_id: number;
        payment_status: string;
        appointment_status: string;
        reservation_active: number;
        start_at: string;
        business_id: number;
      })[]
    >(
      `
        SELECT
          ps.id AS submission_id,
          ps.payment_id,
p.appointment_id,
ps.status AS submission_status,
          p.status AS payment_status,
          a.status AS appointment_status,
          (
            a.reservation_expires_at IS NOT NULL
            AND a.reservation_expires_at > NOW()
          ) AS reservation_active,
          DATE_FORMAT(
            a.start_at,
            '%Y-%m-%d %H:%i:%s'
          ) AS start_at,
          a.business_id
        FROM payment_submissions ps
        INNER JOIN payments p
          ON p.id = ps.payment_id
        INNER JOIN appointments a
          ON a.id = p.appointment_id
          AND a.business_id = p.business_id
        WHERE ps.id = ?
          AND p.business_id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [submissionId, auth.businessId],
    );

    if (rows.length === 0) {
      await connection.rollback();

      return NextResponse.json(
        { message: "Payment submission not found" },
        { status: 404 },
      );
    }

    const submission = rows[0];

    if (
      submission.submission_status !== "PENDING" ||
      submission.payment_status !== "SUBMITTED" ||
      submission.appointment_status !== "PENDING_DEPOSIT"
    ) {
      await connection.rollback();

      return NextResponse.json(
        { message: "This payment is no longer awaiting verification" },
        { status: 409 },
      );
    }

    if (!submission.reservation_active) {
      await connection.rollback();

      return NextResponse.json(
        { message: "The appointment reservation has expired" },
        { status: 410 },
      );
    }

    if (action === "APPROVE") {
      const [submissionUpdate] = await connection.execute<ResultSetHeader>(
        `
            UPDATE payment_submissions
            SET
              status = 'APPROVED',
              verified_by_user_id = ?,
              verified_at = NOW(),
              rejection_reason = NULL
            WHERE id = ?
              AND status = 'PENDING'
          `,
        [auth.userId, submissionId],
      );

      if (submissionUpdate.affectedRows !== 1) {
        throw new Error("SUBMISSION_UPDATE_FAILED");
      }

      const [paymentUpdate] = await connection.execute<ResultSetHeader>(
        `
            UPDATE payments
            SET
              status = 'COMPLETED',
              received_by_user_id = ?,
              received_at = NOW()
            WHERE id = ?
              AND status = 'SUBMITTED'
          `,
        [auth.userId, submission.payment_id],
      );

      if (paymentUpdate.affectedRows !== 1) {
        throw new Error("PAYMENT_UPDATE_FAILED");
      }

      const [appointmentUpdate] = await connection.execute<ResultSetHeader>(
        `
            UPDATE appointments
            SET
              status = 'CONFIRMED',
              reservation_expires_at = NULL
            WHERE id = (
              SELECT appointment_id
              FROM payments
              WHERE id = ?
            )
              AND business_id = ?
              AND status = 'PENDING_DEPOSIT'
              AND reservation_expires_at > NOW()
          `,
        [submission.payment_id, auth.businessId],
      );

      if (appointmentUpdate.affectedRows !== 1) {
        throw new Error("APPOINTMENT_CONFIRMATION_FAILED");
      }

      const parsedStart = parseNaiveDateTime(submission.start_at);

      if (!parsedStart) {
        throw new Error("INVALID_APPOINTMENT_START_TIME");
      }

      await insertWhatsAppReminder(connection, {
        appointmentId: Number(submission.appointment_id),
        businessId: Number(submission.business_id),
        date: parsedStart.date,
        startMinutes: parsedStart.totalMinutes,
      });

      await connection.commit();

      return NextResponse.json({
        message: "Payment verified and appointment confirmed",
        paymentStatus: "COMPLETED",
        appointmentStatus: "CONFIRMED",
      });
    }

    // Rejection allows the customer to submit another payment
    // reference while the original reservation is still active.

    const [submissionUpdate] = await connection.execute<ResultSetHeader>(
      `
          UPDATE payment_submissions
          SET
            status = 'REJECTED',
            verified_by_user_id = ?,
            verified_at = NOW(),
            rejection_reason = ?
          WHERE id = ?
            AND status = 'PENDING'
        `,
      [auth.userId, rejectionReason.trim(), submissionId],
    );

    if (submissionUpdate.affectedRows !== 1) {
      throw new Error("SUBMISSION_UPDATE_FAILED");
    }

    const [paymentUpdate] = await connection.execute<ResultSetHeader>(
      `
          UPDATE payments
          SET status = 'PENDING'
          WHERE id = ?
            AND status = 'SUBMITTED'
        `,
      [submission.payment_id],
    );

    if (paymentUpdate.affectedRows !== 1) {
      throw new Error("PAYMENT_UPDATE_FAILED");
    }

    await connection.commit();

    return NextResponse.json({
      message: "Payment submission rejected. Customer may submit again.",
      paymentStatus: "PENDING",
      appointmentStatus: "PENDING_DEPOSIT",
    });
  } catch (error: any) {
    if (connection) {
      try {
        await connection.rollback();
      } catch {}
    }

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

    console.error("VERIFY PAYMENT ERROR:", error);

    return NextResponse.json(
      { message: "Failed to verify payment" },
      { status: 500 },
    );
  } finally {
    connection?.release();
  }
}
