import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";
import { createIndividualBooking } from "@/lib/booking/createIndividualBooking";
import { isBookingError } from "@/lib/booking/errors";
import { publicBookingErrorResponse } from "@/lib/booking/http";
import pool from "@/lib/db";

const corsHeaders = {
  "Access-Control-Allow-Origin": "http://127.0.0.1:5500",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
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
      (RowDataPacket & { business_id: number })[]
    >(
      `
      SELECT
        bs.business_id
      FROM business_sites bs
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

    const multiplier =
      service.booking_type === "GROUP" ? requestedParticipantCount : 1;

    const totalPrice =
      (Math.round(Number(service.price) * 100) * multiplier) / 100;

    const requiredDeposit = requiresDeposit
      ? (Math.round(Number(service.deposit_amount) * 100) * multiplier) / 100
      : 0;

    if (requiresDeposit) {
      return NextResponse.json(
        {
          code: "DEPOSIT_REQUIRED",
          message: "A deposit is required to confirm this booking",
          totalPrice,
          requiredDeposit,
          remainingBalance:
            Math.round((totalPrice - requiredDeposit) * 100) / 100,
        },
        {
          status: 402,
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

    await connection.commit();

    return NextResponse.json(
      {
        message: "Appointment booked successfully",
        appointmentId: result.appointmentId,
        customerId: result.customerId,
        staffId: result.staffId,
        serviceId: targetServiceId,
        startAt: result.startAt,
        endAt: result.endAt,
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
