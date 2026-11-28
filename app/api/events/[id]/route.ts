import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";

import { getAuthUser, requireActiveUser } from "@/lib/auth";
import pool from "@/lib/db";
import { mapDomainError } from "@/lib/booking/http";

type EventStatus = "DRAFT" | "PUBLISHED" | "CANCELLED" | "COMPLETED";

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const auth = getAuthUser(request);
    await requireActiveUser(auth);

    if (auth.businessId == null) {
      return NextResponse.json(
        { message: "Business setup is required" },
        { status: 403 },
      );
    }

    if (auth.role !== "OWNER") {
      return NextResponse.json(
        { message: "Only the owner can edit events" },
        { status: 403 },
      );
    }

    const { id } = await context.params;
    const eventId = Number(id);

    if (!Number.isInteger(eventId) || eventId <= 0) {
      return NextResponse.json(
        { message: "Invalid event ID" },
        { status: 400 },
      );
    }

    const body = await request.json();

    const {
      name,
      description,
      startAt,
      endAt,
      location,
      capacity,
      price,
      status,
    } = body;

    const parsedCapacity = Number(capacity);
    const parsedPrice = Number(price);

    if (
      !name ||
      !startAt ||
      !endAt ||
      !Number.isInteger(parsedCapacity) ||
      parsedCapacity <= 0 ||
      !Number.isFinite(parsedPrice) ||
      parsedPrice < 0
    ) {
      return NextResponse.json(
        { message: "Invalid event data" },
        { status: 400 },
      );
    }

    const allowedStatuses: EventStatus[] = [
      "DRAFT",
      "PUBLISHED",
      "CANCELLED",
      "COMPLETED",
    ];

    if (!allowedStatuses.includes(status)) {
      return NextResponse.json(
        { message: "Invalid event status" },
        { status: 400 },
      );
    }

    const start = new Date(startAt);
    const end = new Date(endAt);

    if (
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      end <= start
    ) {
      return NextResponse.json(
        { message: "Event end time must be after start time" },
        { status: 400 },
      );
    }

    const [existingRows] = await pool.query<RowDataPacket[]>(
      `
      SELECT id
      FROM events
      WHERE id = ?
        AND business_id = ?
        AND is_active = TRUE
      `,
      [eventId, auth.businessId],
    );

    if (existingRows.length === 0) {
      return NextResponse.json({ message: "Event not found" }, { status: 404 });
    }

    await pool.query<ResultSetHeader>(
      `
      UPDATE events
      SET
        name = ?,
        description = ?,
        start_at = ?,
        end_at = ?,
        location = ?,
        capacity = ?,
        price = ?,
        status = ?
      WHERE id = ?
        AND business_id = ?
      `,
      [
        String(name).trim(),
        description?.toString().trim() || null,
        start,
        end,
        location?.toString().trim() || null,
        parsedCapacity,
        parsedPrice,
        status,
        eventId,
        auth.businessId,
      ],
    );

    return NextResponse.json({
      message: "Event updated successfully",
    });
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to update event");
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const auth = getAuthUser(request);
    await requireActiveUser(auth);

    if (auth.businessId == null) {
      return NextResponse.json(
        { message: "Business setup is required" },
        { status: 403 },
      );
    }

    if (auth.role !== "OWNER") {
      return NextResponse.json(
        { message: "Only the owner can update events" },
        { status: 403 },
      );
    }

    const { id } = await context.params;
    const eventId = Number(id);

    if (!Number.isInteger(eventId) || eventId <= 0) {
      return NextResponse.json(
        { message: "Invalid event ID" },
        { status: 400 },
      );
    }

    const body = await request.json();

    if (body.status != null) {
      const allowedStatuses: EventStatus[] = [
        "DRAFT",
        "PUBLISHED",
        "CANCELLED",
        "COMPLETED",
      ];

      if (!allowedStatuses.includes(body.status)) {
        return NextResponse.json(
          { message: "Invalid event status" },
          { status: 400 },
        );
      }

      const [result] = await pool.query<ResultSetHeader>(
        `
        UPDATE events
        SET status = ?
        WHERE id = ?
          AND business_id = ?
          AND is_active = TRUE
        `,
        [body.status, eventId, auth.businessId],
      );

      if (result.affectedRows === 0) {
        return NextResponse.json(
          { message: "Event not found" },
          { status: 404 },
        );
      }

      return NextResponse.json({
        message: "Event status updated successfully",
      });
    }

    const [result] = await pool.query<ResultSetHeader>(
      `
      UPDATE events
      SET is_active = FALSE
      WHERE id = ?
        AND business_id = ?
        AND is_active = TRUE
      `,
      [eventId, auth.businessId],
    );

    if (result.affectedRows === 0) {
      return NextResponse.json({ message: "Event not found" }, { status: 404 });
    }

    return NextResponse.json({
      message: "Event deleted successfully",
    });
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to update event");
  }
}
