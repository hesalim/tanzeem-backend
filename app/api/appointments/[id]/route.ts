import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";
import { lockAppointmentForUpdate } from "@/lib/booking/lockStaff";
import { mapDomainError } from "@/lib/booking/http";
import { updateIndividualBooking } from "@/lib/booking/updateIndividualBooking";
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

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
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
    const { id } = await params;
    const appointmentId = Number(id);

    if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
      return NextResponse.json(
        { message: "Appointment not found" },
        { status: 404 },
      );
    }

    const body = await request.json();

    const {
      customerId,
      staffId: requestedStaffId,
      startAt,
      endAt,
      notes,
      services,
      participantCount,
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

    await connection.beginTransaction();

    const existingAppointment = await lockAppointmentForUpdate(
      connection,
      businessId,
      appointmentId,
    );

    let targetStaffId: number;

    if (auth.role === "STAFF") {
      if (auth.staffId == null) {
        await connection.rollback();

        return NextResponse.json(
          { message: "Staff account is required" },
          { status: 403 },
        );
      }

      if (Number(existingAppointment.staff_id) !== auth.staffId) {
        await connection.rollback();

        return NextResponse.json(
          { message: "You can only edit your own appointments" },
          { status: 403 },
        );
      }

      targetStaffId = auth.staffId;
    } else if (auth.role === "OWNER") {
      targetStaffId = requestedStaffId
        ? Number(requestedStaffId)
        : Number(existingAppointment.staff_id);
    } else {
      await connection.rollback();

      return NextResponse.json({ message: "Access denied" }, { status: 403 });
    }

    const result = await updateIndividualBooking(connection, {
      appointmentId,
      businessId,
      staffId: targetStaffId,
      customerId: Number(customerId),
      serviceIds,
      startAt: String(startAt),
      participantCount: requestedParticipantCount,
      notes: notes ?? null,
    });

    await connection.commit();

    return NextResponse.json({
      message: "Appointment updated successfully",
      staffId: result.staffId,
    });
  } catch (error: unknown) {
    try {
      await connection.rollback();
    } catch {}

    return mapDomainError(error, "Failed to update appointment");
  } finally {
    connection.release();
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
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
    const { id } = await params;
    const body = await request.json();
    const { status } = body;

    if (
      status !== "CONFIRMED" &&
      status !== "COMPLETED" &&
      status !== "CANCELLED"
    ) {
      return NextResponse.json(
        { message: "Invalid appointment status" },
        { status: 400 },
      );
    }

    const [appointmentRows] = await pool.query<RowDataPacket[]>(
      `
        SELECT
          id,
          staff_id
        FROM appointments
        WHERE id = ?
          AND business_id = ?
        LIMIT 1
      `,
      [id, businessId],
    );

    if (appointmentRows.length === 0) {
      return NextResponse.json(
        { message: "Appointment not found" },
        { status: 404 },
      );
    }

    const appointment = appointmentRows[0];

    if (auth.role === "STAFF") {
      if (auth.staffId == null) {
        return NextResponse.json(
          { message: "Staff account is required" },
          { status: 403 },
        );
      }

      if (Number(appointment.staff_id) !== auth.staffId) {
        return NextResponse.json(
          { message: "You can only update your own appointments" },
          { status: 403 },
        );
      }
    } else if (auth.role !== "OWNER") {
      return NextResponse.json({ message: "Access denied" }, { status: 403 });
    }

    const [result] = await pool.execute<ResultSetHeader>(
      `
        UPDATE appointments
        SET status = ?
        WHERE id = ?
          AND business_id = ?
      `,
      [status, id, businessId],
    );

    if (result.affectedRows === 0) {
      return NextResponse.json(
        { message: "Appointment not found" },
        { status: 404 },
      );
    }

    if (status === "CANCELLED") {
      await pool.execute(
        `
          UPDATE appointment_reminders
          SET status = 'CANCELLED'
          WHERE appointment_id = ?
            AND business_id = ?
            AND channel = 'WHATSAPP'
            AND status IN ('PENDING', 'FAILED')
        `,
        [id, businessId],
      );
    }

    return NextResponse.json({
      message: "Appointment status updated successfully",
    });
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to update appointment status");
  }
}
