import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";
import { createIndividualBooking } from "@/lib/booking/createIndividualBooking";
import { isBookingError } from "@/lib/booking/errors";
import { publicBookingErrorResponse } from "@/lib/booking/http";
import pool from "@/lib/db";
import { lockBookingForm, validateBookingAnswers } from "@/lib/bookingQuestions";
import { lockStaffForUpdate } from "@/lib/booking/lockStaff";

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
        { status: 400, headers: corsHeaders },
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
        { status: 404, headers: corsHeaders },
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

    await connection.beginTransaction();

    // Serialize against changes to the form and validate before creating customer/appointment rows.
    await lockStaffForUpdate(connection, businessId, targetStaffId);
    const form = await lockBookingForm(connection,businessId);
    const bookingAnswers = validateBookingAnswers(form,targetServiceId,body.bookingQuestionsVersion,body.bookingAnswers);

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

    if (bookingAnswers.length) {
      await connection.execute("UPDATE appointments SET booking_answers=? WHERE id=? AND business_id=?",
        [JSON.stringify(bookingAnswers),result.appointmentId,businessId]);
    }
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

    if (isBookingError(error) && error.code === "BOOKING_FORM_CHANGED") {
      return NextResponse.json({message:error.message,code:error.code},{status:409,headers:corsHeaders});
    }
    const mapped = publicBookingErrorResponse(error);

    if (mapped) {
      const headers = new Headers(mapped.headers);
      for (const [key,value] of Object.entries(corsHeaders)) headers.set(key,value);
      return new Response(mapped.body,{status:mapped.status,headers});
    }

    if (isBookingError(error)) {
      return NextResponse.json(
        { message: error.message },
        { status: error.status, headers: corsHeaders },
      );
    }

    console.error("PUBLIC BOOKING ERROR:", error);

    return NextResponse.json(
      { message: "Failed to create booking" },
      { status: 500, headers: corsHeaders },
    );
  } finally {
    connection.release();
  }
}

