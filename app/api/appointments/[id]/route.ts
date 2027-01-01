import { scheduleWhatsAppOnConfirmation } from "@/lib/booking/reminders";
import { canScheduleTeam } from "@/lib/permissions";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";
import { lockAppointmentForUpdate, lockStaffForUpdate } from "@/lib/booking/lockStaff";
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
    const auth = getAuthUser(request);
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
    } else if (canScheduleTeam(auth.role)) {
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
  const connection = await pool.getConnection();
  try {
    const auth = getAuthUser(request);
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

    await connection.beginTransaction();
    const [appointmentRows] = await connection.query<RowDataPacket[]>(
      `
        SELECT
          id,
          staff_id, status,
          (status = 'PENDING_DEPOSIT' AND reservation_expires_at IS NOT NULL AND reservation_expires_at <= NOW()) AS reservation_expired
        FROM appointments
        WHERE id = ?
          AND business_id = ?
        LIMIT 1 FOR UPDATE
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
    } else if (!canScheduleTeam(auth.role)) {
      return NextResponse.json({ message: "Access denied" }, { status: 403 });
    }

    await lockStaffForUpdate(connection, businessId, Number(appointment.staff_id));
    if (status !== 'CANCELLED' && (['CANCELLED', 'EXPIRED'].includes(appointment.status) || appointment.reservation_expired)) {
      return NextResponse.json({ message: 'Cancelled or expired bookings cannot be reopened. Create a new booking instead.' }, { status: 409 });
    }
    const [result] = await connection.execute<ResultSetHeader>(
      `
        UPDATE appointments
        SET status = ?
        WHERE id = ?
          AND business_id = ?
          AND (? = 'CANCELLED' OR status NOT IN ('CANCELLED', 'EXPIRED'))
          AND (? = 'CANCELLED' OR status <> 'PENDING_DEPOSIT' OR reservation_expires_at IS NULL OR reservation_expires_at > NOW())
      `,
      [status, id, businessId, status, status],
    );

    if (result.affectedRows === 0) {
      return NextResponse.json(
        { message: "Appointment not found" },
        { status: 404 },
      );
    }

    // Only an actual pending-to-confirmed transition queues a confirmation.
    if (status === "CONFIRMED" && ["PENDING","PENDING_DEPOSIT"].includes(appointment.status)) {
      await scheduleWhatsAppOnConfirmation(connection, { appointmentId: Number(id), businessId });
    }

    if (status === "CANCELLED" || status === "COMPLETED") {
      await connection.execute(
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

    await connection.commit();
    return NextResponse.json({
      message: "Appointment status updated successfully",
    });
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to update appointment status");
  } finally {
    try { await connection.rollback(); } finally { connection.release(); }
  }
}

