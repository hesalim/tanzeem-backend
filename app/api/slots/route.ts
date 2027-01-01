import { canScheduleTeam } from "@/lib/permissions";
import type { RowDataPacket } from "mysql2";
import { NextResponse } from "next/server";
import { getAuthUser, requireActiveUser } from "@/lib/auth";
import pool from "@/lib/db";
import { getAvailableSlots } from "@/lib/scheduling/getAvailableSlots";

type ServiceRow = RowDataPacket & {
  id: number;
  duration_minutes: number;
  booking_type: "INDIVIDUAL" | "GROUP" | "COUPLE";
  session_type: "PRIVATE" | "PUBLIC";
  max_participants: number | null;
};

type AssignmentRow = RowDataPacket & {
  service_id: number;
};

function parsePositiveInt(value: string | null) {
  if (value == null || value.trim() === "") {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return null;
  }

  return parsed;
}

function parseServiceIds(value: string | null) {
  if (value == null || value.trim() === "") {
    return [];
  }

  const ids = value
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isInteger(id) && id > 0);

  return [...new Set(ids)];
}

export async function GET(request: Request) {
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
    const { searchParams } = new URL(request.url);
    const date = searchParams.get("date");
    const requestedStaffId = parsePositiveInt(searchParams.get("staffId"));
    const serviceIds = parseServiceIds(searchParams.get("serviceIds"));
    const excludeAppointmentId = parsePositiveInt(
      searchParams.get("excludeAppointmentId"),
    );

    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json(
        { message: "A valid date is required" },
        { status: 400 },
      );
    }

    if (!requestedStaffId) {
      return NextResponse.json(
        { message: "Team member is required" },
        { status: 400 },
      );
    }

    if (serviceIds.length === 0) {
      return NextResponse.json(
        { message: "Services are required" },
        { status: 400 },
      );
    }

    let staffId = requestedStaffId;

    if (auth.role === "STAFF") {
      if (auth.staffId == null) {
        return NextResponse.json(
          { message: "Staff account is required" },
          { status: 403 },
        );
      }

      if (requestedStaffId !== auth.staffId) {
        return NextResponse.json(
          { message: "You can only load your own available times" },
          { status: 403 },
        );
      }

      staffId = auth.staffId;
    } else if (!canScheduleTeam(auth.role)) {
      return NextResponse.json({ message: "Access denied" }, { status: 403 });
    }

    const [staffRows] = await pool.query<RowDataPacket[]>(
      `
      SELECT id
      FROM staff
      WHERE id = ?
        AND business_id = ?
        AND is_active = TRUE
      LIMIT 1
      `,
      [staffId, businessId],
    );

    if (staffRows.length === 0) {
      return NextResponse.json(
        { message: "Team member not found" },
        { status: 404 },
      );
    }

    const placeholders = serviceIds.map(() => "?").join(", ");

    const [serviceRows] = await pool.query<ServiceRow[]>(
      `
      SELECT
        id,
        duration_minutes, booking_type, session_type, max_participants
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

    const [assignmentRows] = await pool.query<AssignmentRow[]>(
      `
      SELECT service_id
      FROM staff_services
      WHERE staff_id = ?
        AND service_id IN (${placeholders})
      `,
      [staffId, ...serviceIds],
    );

    const assignedServiceIds = new Set(
      assignmentRows.map((row) => Number(row.service_id)),
    );

    if (serviceIds.some((serviceId) => !assignedServiceIds.has(serviceId))) {
      return NextResponse.json(
        {
          message:
            "One or more services are not assigned to this team member",
        },
        { status: 400 },
      );
    }

    const durationByServiceId = new Map(
      serviceRows.map((row) => [Number(row.id), Number(row.duration_minutes)]),
    );

    let durationMinutes = 0;

    for (const serviceId of serviceIds) {
      const duration = durationByServiceId.get(serviceId);

      if (duration == null || duration <= 0) {
        return NextResponse.json(
          { message: "Invalid service duration" },
          { status: 400 },
        );
      }

      durationMinutes += duration;
    }

    const publicService = serviceRows.find(s => s.session_type === "PUBLIC");
    if (serviceRows.length > 1 && serviceRows.some(s => s.session_type === "PUBLIC" || s.booking_type !== "INDIVIDUAL")) {
      return NextResponse.json({ message: "Public, group and couple bookings must contain one service" }, { status: 400 });
    }
    const count = Number(searchParams.get("participantCount") ?? (serviceRows[0].booking_type === "COUPLE" ? 2 : 1));
    if (!Number.isInteger(count) || count < 1 || (serviceRows[0].booking_type === "COUPLE" && count !== 2) ||
        (serviceRows[0].booking_type === "INDIVIDUAL" && count !== 1)) {
      return NextResponse.json({ message: "Invalid participant count" }, { status: 400 });
    }
    if (publicService && (!Number.isInteger(Number(publicService.max_participants)) || Number(publicService.max_participants) < 1)) {
      return NextResponse.json({ message: "Public service has no valid capacity" }, { status: 400 });
    }
    const result = await getAvailableSlots({
      businessId,
      staffId,
      date,
      durationMinutes,
      ...(publicService ? { publicSession: { serviceId: Number(publicService.id), capacity: Number(publicService.max_participants), participantCount: count } } : {}),
      excludeAppointmentId,
    });

    return NextResponse.json({
      date: result.date,
      staffId: result.staffId,
      serviceIds,
      durationMinutes: result.durationMinutes,
      intervalMinutes: result.intervalMinutes,
      slots: result.slots,
      ...(result.reason ? { reason: result.reason } : {}),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";

    if (message === "UNAUTHORIZED") {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    if (message === "ACCOUNT_INACTIVE") {
      return NextResponse.json(
        { message: "This account is inactive" },
        { status: 403 },
      );
    }

    if (message === "STAFF_ACCOUNT_NOT_LINKED") {
      return NextResponse.json(
        { message: "Staff account is not linked correctly" },
        { status: 403 },
      );
    }

    if (error instanceof Error && error.message === "FORBIDDEN") return Response.json({message:"Access denied"},{status:403});

    console.error("GET slots error:", error);

    return NextResponse.json(
      { message: "Failed to load available slots" },
      { status: 500 },
    );
  }
}

