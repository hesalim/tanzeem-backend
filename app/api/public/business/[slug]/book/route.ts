import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";
import { createIndividualBooking } from "@/lib/booking/createIndividualBooking";
import { isBookingError } from "@/lib/booking/errors";
import { publicBookingErrorResponse } from "@/lib/booking/http";
import pool from "@/lib/db";
import { createHash, randomBytes } from "node:crypto";

const corsHeaders = {
  "Access-Control-Allow-Origin": "http://127.0.0.1:5500",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Booking-Token",
  "Cache-Control": "no-store",
};

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders,
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const connection = await pool.getConnection();

  try {
    const { slug } = await params;
    const body = await request.json();

    const {
      firstName,
      lastName,
      phone,
      email,
      notes,
      staffId,
      serviceId,
      startAt,
      participantCount,
    } = body;

    if (
      !firstName ||
      firstName.trim().length === 0 ||
      !phone ||
      phone.trim().length === 0 ||
      !staffId ||
      !serviceId ||
      !startAt
    ) {
      return NextResponse.json(
        {
          message:
            "First name, phone, service, staff member and appointment time are required",
        },
        { status: 400 },
      );
    }

    const [siteRows] = await connection.query<
      (RowDataPacket & {
        business_id: number;
        whish_number: string | null;
      })[]
    >(
      `
  SELECT
    bs.business_id,
    b.whish_number
  FROM business_sites bs
  INNER JOIN businesses b
    ON b.id = bs.business_id
  WHERE bs.slug = ?
    AND bs.is_published = TRUE
  LIMIT 1
  `,
      [slug],
    );

    if (siteRows.length === 0) {
      return NextResponse.json(
        { message: "Business website not found" },
        { status: 404 },
      );
    }

    const businessId = Number(siteRows[0].business_id);
    const whishNumber = siteRows[0].whish_number;
    const targetStaffId = Number(staffId);
    const targetServiceId = Number(serviceId);
    const requestedParticipantCount = Number(participantCount ?? 1);

    if (
      !Number.isInteger(targetStaffId) ||
      targetStaffId <= 0 ||
      !Number.isInteger(targetServiceId) ||
      targetServiceId <= 0 ||
      !Number.isInteger(requestedParticipantCount) ||
      requestedParticipantCount <= 0
    ) {
      return NextResponse.json(
        {
          message: "Invalid booking information",
        },
        {
          status: 400,
          headers: corsHeaders,
        },
      );
    }

    const [serviceRows] = await connection.query<
      (RowDataPacket & {
        booking_type: "INDIVIDUAL" | "GROUP" | "COUPLE";
        max_participants: number | null;
        requires_deposit: number;
        deposit_amount: string | number;
        price: string | number;
      })[]
    >(
      `
  SELECT
    booking_type,
    max_participants,
    requires_deposit,
    deposit_amount,
    price
  FROM services
  WHERE id = ?
    AND business_id = ?
    AND is_active = TRUE
  LIMIT 1
  `,
      [targetServiceId, businessId],
    );

    if (serviceRows.length === 0) {
      return NextResponse.json(
        {
          message: "Service not found",
        },
        {
          status: 404,
          headers: corsHeaders,
        },
      );
    }

    const service = serviceRows[0];

    if (service.booking_type === "INDIVIDUAL") {
      if (requestedParticipantCount !== 1) {
        return NextResponse.json(
          {
            message: "Individual services require exactly 1 participant",
          },
          {
            status: 400,
            headers: corsHeaders,
          },
        );
      }
    }

    if (service.booking_type === "GROUP") {
      const maxParticipants = Number(service.max_participants);

      if (!Number.isInteger(maxParticipants) || maxParticipants <= 0) {
        return NextResponse.json(
          {
            message: "This group service has no valid participant limit",
          },
          {
            status: 400,
            headers: corsHeaders,
          },
        );
      }

      if (requestedParticipantCount > maxParticipants) {
        return NextResponse.json(
          {
            message: `Maximum ${maxParticipants} participants allowed`,
          },
          {
            status: 400,
            headers: corsHeaders,
          },
        );
      }
    }

    if (service.booking_type === "COUPLE") {
      if (requestedParticipantCount !== 2) {
        return NextResponse.json(
          {
            message: "Couple services require exactly 2 participants",
          },
          {
            status: 400,
            headers: corsHeaders,
          },
        );
      }
    }
    const requiresDeposit = Number(service.requires_deposit) === 1;
    if (requiresDeposit && !whishNumber?.trim()) {
      return NextResponse.json(
        {
          message:
            "This business has not configured its Whish receiving number",
        },
        {
          status: 400,
          headers: corsHeaders,
        },
      );
    }

    await connection.beginTransaction();

    const result = await createIndividualBooking(connection, {
      businessId,
      staffId: targetStaffId,
      serviceIds: [targetServiceId],
      startAt: String(startAt),
      participantCount: requestedParticipantCount,
      notes: notes?.trim() || null,
      createdByUserId: null,
      requireDeposit: requiresDeposit,
      resolveCustomer: async (txn) => {
        const cleanedPhone = phone.trim();

        const [customerRows] = await txn.query<
          (RowDataPacket & { id: number })[]
        >(
          `
            SELECT id
            FROM customers
            WHERE business_id = ?
              AND phone = ?
              AND is_active = TRUE
            LIMIT 1
          `,
          [businessId, cleanedPhone],
        );

        if (customerRows.length > 0) {
          return Number(customerRows[0].id);
        }

        const [customerResult] = await txn.query<ResultSetHeader>(
          `
            INSERT INTO customers (
              business_id,
              first_name,
              last_name,
              phone,
              email
            )
            VALUES (?, ?, ?, ?, ?)
          `,
          [
            businessId,
            firstName.trim(),
            lastName?.trim() || null,
            cleanedPhone,
            email?.trim().toLowerCase() || null,
          ],
        );

        return Number(customerResult.insertId);
      },
    });

    let reservationExpiresAt: string | null = null;
    let submissionToken: string | null = null;
    if (requiresDeposit) {
      submissionToken = randomBytes(32).toString("hex");

      const submissionTokenHash = createHash("sha256")
        .update(submissionToken)
        .digest("hex");
      await connection.execute(
        `
     INSERT INTO payments (
    business_id,
    appointment_id,
    amount,
    currency,
    method,
    recipient_whish_number,
    submission_token_hash,
    status
)
     VALUES (?, ?, ?, 'USD', 'WHISH', ?, ?, 'PENDING')
    `,
        [
          businessId,
          result.appointmentId,
          result.totalDeposit,
          whishNumber,
          submissionTokenHash,
        ],
      );

      const [reservationRows] = await connection.query<
        (RowDataPacket & {
          reservation_expires_at: string | null;
        })[]
      >(
        `
      SELECT DATE_FORMAT(
        reservation_expires_at,
        '%Y-%m-%dT%H:%i:%s'
      ) AS reservation_expires_at
      FROM appointments
      WHERE id = ?
        AND business_id = ?
      LIMIT 1
    `,
        [result.appointmentId, businessId],
      );

      reservationExpiresAt = reservationRows[0]?.reservation_expires_at ?? null;
    }
    await connection.commit();

    return NextResponse.json(
      {
        message: requiresDeposit
          ? "Appointment reserved. Deposit payment required."
          : "Appointment booked successfully",

        appointmentId: result.appointmentId,
        customerId: result.customerId,
        staffId: result.staffId,
        serviceId: targetServiceId,

        startAt: result.startAt,
        endAt: result.endAt,

        status: result.status,

        totalPrice: result.totalPrice,
        requiredDeposit: result.totalDeposit,
        remainingBalance: result.totalPrice - result.totalDeposit,

        payment: requiresDeposit
          ? {
              method: "WHISH",
              recipientNumber: whishNumber,
              amount: result.totalDeposit,
              currency: "USD",
              status: "PENDING",
              reservationExpiresAt,
              submissionToken,
            }
          : null,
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

    const mapped = publicBookingErrorResponse(error);

    if (mapped) {
      return mapped;
    }

    if (isBookingError(error)) {
      return NextResponse.json(
        { message: error.message },
        { status: error.status },
      );
    }

    console.error("PUBLIC BOOKING ERROR:", error);

    return NextResponse.json(
      { message: "Failed to create booking" },
      { status: 500 },
    );
  } finally {
    connection.release();
  }
}
