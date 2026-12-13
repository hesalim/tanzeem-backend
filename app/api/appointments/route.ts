import type { RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";
import { createIndividualBooking } from "@/lib/booking/createIndividualBooking";
import { mapDomainError } from "@/lib/booking/http";
import { getAuthUser, requireActiveUser } from "@/lib/auth";
import pool from "@/lib/db";

function parseServiceIds(services: unknown) {
  if (!Array.isArray(services) || services.length === 0) {
    return null;
  }

  const serviceIds: number[] = [];

  for (const service of services) {
    const serviceId = Number(
      service && typeof service === "object" && "serviceId" in service
        ? service.serviceId
        : NaN,
    );

    if (!Number.isInteger(serviceId) || serviceId <= 0) {
      return null;
    }

    serviceIds.push(serviceId);
  }

  return serviceIds;
}

export async function GET(request: Request) {
  try {
    const auth = await getAuthUser(request);
    await requireActiveUser(auth);
    if (auth.businessId == null) {
      return NextResponse.json(
        { message: "Business setup is required" },
        { status: 403 },
      );
    }

    const businessId = auth.businessId;

    let appointmentQuery = `
      SELECT
        a.id,
        a.business_id,
        a.customer_id,
        a.staff_id,
        a.start_at,
        a.end_at,
        a.status,
        a.total_price,
        a.participant_count,
        a.notes,
        a.created_by_user_id,

        c.first_name AS customer_first_name,
        c.last_name AS customer_last_name,
        c.phone AS customer_phone,

        s.first_name AS staff_first_name,
        s.last_name AS staff_last_name

      FROM appointments a

      JOIN customers c
        ON c.id = a.customer_id

      JOIN staff s
        ON s.id = a.staff_id

      WHERE a.business_id = ?
    `;

    const params: Array<number> = [businessId];

    if (auth.role === "STAFF") {
      if (auth.staffId == null) {
        return NextResponse.json(
          { message: "Staff account is required" },
          { status: 403 },
        );
      }

      appointmentQuery += `
        AND a.staff_id = ?
      `;

      params.push(auth.staffId);
    }

    appointmentQuery += `
      ORDER BY a.start_at
    `;

    const [appointmentRows] = await pool.query<RowDataPacket[]>(
      appointmentQuery,
      params,
    );

    for (const appointment of appointmentRows) {
      const [serviceRows] = await pool.query<RowDataPacket[]>(
        `
     SELECT
  s.id,
  s.name,
  s.booking_type,
  s.max_participants,
  aps.price,
  aps.duration_minutes

        FROM appointment_services aps

        JOIN services s
          ON s.id = aps.service_id

        WHERE aps.appointment_id = ?

        ORDER BY s.name
        `,
        [appointment.id],
      );

      appointment.services = serviceRows;
    }

    return NextResponse.json(appointmentRows);
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to load appointments");
  }
}

export async function POST(request: Request) {
  const connection = await pool.getConnection();

  try {
    const auth = await getAuthUser(request);
    await requireActiveUser(auth);
    if (auth.businessId == null) {
      return NextResponse.json(
        { message: "Business setup is required" },
        { status: 403 },
      );
    }

    const businessId = auth.businessId;
    const body = await request.json();

    const {
      customerId,
      staffId: requestedStaffId,
      startAt,
      endAt,
      notes,
      participantCount,
      services,
    } = body;

    if (!customerId || !startAt || !endAt || !services) {
      return NextResponse.json(
        { message: "Missing required fields" },
        { status: 400 },
      );
    }

    const serviceIds = parseServiceIds(services);

    if (!serviceIds) {
      return NextResponse.json(
        { message: "Missing required fields" },
        { status: 400 },
      );
    }
    const requestedParticipantCount = Number(participantCount ?? 1);

    if (
      !Number.isInteger(requestedParticipantCount) ||
      requestedParticipantCount <= 0
    ) {
      return NextResponse.json(
        { message: "Invalid participant count" },
        { status: 400 },
      );
    }

    const placeholders = serviceIds.map(() => "?").join(", ");

    const [serviceRows] = await connection.query<
      (RowDataPacket & {
        id: number;
        booking_type: "INDIVIDUAL" | "GROUP" | "COUPLE";
        max_participants: number | null;
      })[]
    >(
      `
    SELECT
      id,
      booking_type,
      max_participants
    FROM services
    WHERE business_id = ?
      AND is_active = TRUE
      AND id IN (${placeholders})
  `,
      [businessId, ...serviceIds],
    );

    if (serviceRows.length !== serviceIds.length) {
      return NextResponse.json(
        { message: "One or more services were not found" },
        { status: 400 },
      );
    }

    const hasNonIndividualService = serviceRows.some(
      (service) => service.booking_type !== "INDIVIDUAL",
    );

    if (hasNonIndividualService && serviceRows.length !== 1) {
      return NextResponse.json(
        {
          message:
            "Group and couple appointments must contain exactly one service",
        },
        { status: 400 },
      );
    }

    if (serviceRows.length === 1) {
      const service = serviceRows[0];

      if (service.booking_type === "INDIVIDUAL") {
        if (requestedParticipantCount !== 1) {
          return NextResponse.json(
            {
              message: "Individual services require exactly 1 participant",
            },
            { status: 400 },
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
            { status: 400 },
          );
        }

        if (requestedParticipantCount > maxParticipants) {
          return NextResponse.json(
            {
              message: `Maximum ${maxParticipants} participants allowed`,
            },
            { status: 400 },
          );
        }
      }

      if (service.booking_type === "COUPLE") {
        if (requestedParticipantCount !== 2) {
          return NextResponse.json(
            {
              message: "Couple services require exactly 2 participants",
            },
            { status: 400 },
          );
        }
      }
    } else {
      if (requestedParticipantCount !== 1) {
        return NextResponse.json(
          {
            message:
              "Multiple individual services require exactly 1 participant",
          },
          { status: 400 },
        );
      }
    }

    let targetStaffId: number;

    if (auth.role === "STAFF") {
      if (auth.staffId == null) {
        return NextResponse.json(
          { message: "Staff account is required" },
          { status: 403 },
        );
      }

      targetStaffId = auth.staffId;

      if (requestedStaffId && Number(requestedStaffId) !== auth.staffId) {
        return NextResponse.json(
          { message: "You can only create appointments for yourself" },
          { status: 403 },
        );
      }
    } else if (auth.role === "OWNER") {
      if (!requestedStaffId) {
        return NextResponse.json(
          { message: "Team member is required" },
          { status: 400 },
        );
      }

      targetStaffId = Number(requestedStaffId);
    } else {
      return NextResponse.json(
        { message: "You cannot create appointments" },
        { status: 403 },
      );
    }

    await connection.beginTransaction();

    const result = await createIndividualBooking(connection, {
      businessId,
      staffId: targetStaffId,
      customerId: Number(customerId),
      serviceIds,
      startAt: String(startAt),
      participantCount: requestedParticipantCount,
      notes: notes ?? null,
      createdByUserId: auth.userId,
    });

    await connection.commit();

    return NextResponse.json(
      {
        message: "Appointment created successfully",
        appointmentId: result.appointmentId,
        staffId: result.staffId,
      },
      { status: 201 },
    );
  } catch (error: unknown) {
    try {
      await connection.rollback();
    } catch {}

    return mapDomainError(error, "Failed to create appointment");
  } finally {
    connection.release();
  }
}
