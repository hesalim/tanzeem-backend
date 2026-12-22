import type { RowDataPacket } from "mysql2";
import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { getAvailableSlots } from "@/lib/scheduling/getAvailableSlots";

type SiteRow = RowDataPacket & {
  business_id: number;
};

type ServiceRow = RowDataPacket & {
  id: number;
  duration_minutes: number;
  booking_type: "INDIVIDUAL" | "GROUP" | "COUPLE";
  session_type: "PRIVATE" | "PUBLIC";
  max_participants: number | null;
};

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  try {
    const { slug } = await params;
    const { searchParams } = new URL(request.url);
    const date = searchParams.get("date");
    const staffId = Number(searchParams.get("staffId"));
    const serviceId = Number(searchParams.get("serviceId"));

    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json(
        { message: "A valid date is required" },
        { status: 400 },
      );
    }

    if (!staffId) {
      return NextResponse.json(
        { message: "Team member is required" },
        { status: 400 },
      );
    }

    if (!serviceId) {
      return NextResponse.json(
        { message: "Service is required" },
        { status: 400 },
      );
    }

    const [siteRows] = await pool.query<SiteRow[]>(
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

    const [serviceRows] = await pool.query<ServiceRow[]>(
      `
      SELECT
        s.id,
        s.duration_minutes, s.booking_type, s.session_type, s.max_participants
      FROM services s
      INNER JOIN staff_services ss
        ON ss.service_id = s.id
      WHERE s.id = ?
        AND s.business_id = ?
        AND s.is_active = TRUE
        AND ss.staff_id = ?
      LIMIT 1
      `,
      [serviceId, businessId, staffId],
    );

    if (serviceRows.length === 0) {
      return NextResponse.json(
        { message: "Service is not available for this team member" },
        { status: 400 },
      );
    }

    const durationMinutes = Number(serviceRows[0].duration_minutes);

    if (durationMinutes <= 0) {
      return NextResponse.json(
        { message: "Invalid service duration" },
        { status: 400 },
      );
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
    });

    return NextResponse.json(
      {
        date: result.date,
        staffId: result.staffId,
        serviceId,
        durationMinutes: result.durationMinutes,
        intervalMinutes: result.intervalMinutes,
        slots: result.slots,
        ...(result.reason ? { reason: result.reason } : {}),
      },
      {
        headers: {
          "Access-Control-Allow-Origin": "http://127.0.0.1:5500",
        },
      },
    );
  } catch (error) {
    console.error("PUBLIC SLOTS ERROR:", error);

    return NextResponse.json(
      { message: "Failed to load available slots" },
      { status: 500 },
    );
  }
}
