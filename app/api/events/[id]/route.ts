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
    const auth = await getAuthUser(request);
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
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      const [existingRows] = await connection.query<RowDataPacket[]>(
        `
      SELECT id, status, end_at
FROM events
      WHERE id = ?
        AND business_id = ?
        AND is_active = TRUE
      FOR UPDATE
      `,
        [eventId, auth.businessId],
      );

      if (existingRows.length === 0) {
        await connection.rollback();

        return NextResponse.json(
          { message: "Event not found" },
          { status: 404 },
        );
      }

      const [registrationRows] = await connection.query<RowDataPacket[]>(
        `
      SELECT
        COALESCE(SUM(participant_count), 0)
          AS booked_participants
      FROM event_registrations
      WHERE event_id = ?
        AND status = 'CONFIRMED'
      `,
        [eventId],
      );
      const bookedParticipants = Number(
        registrationRows[0].booked_participants,
      );
      const currentStatus = String(existingRows[0].status);

      const allowedTransitions: Record<string, string[]> = {
        DRAFT: ["DRAFT", "PUBLISHED"],
        PUBLISHED: ["PUBLISHED", "DRAFT", "CANCELLED", "COMPLETED"],
        CANCELLED: [],
        COMPLETED: [],
      };

      if (!(allowedTransitions[currentStatus] ?? []).includes(status)) {
        await connection.rollback();

        return NextResponse.json(
          {
            message:
              "This event cannot be modified or changed to the selected status",
          },
          { status: 409 },
        );
      }

      if (
        currentStatus === "PUBLISHED" &&
        status === "DRAFT" &&
        bookedParticipants > 0
      ) {
        await connection.rollback();

        return NextResponse.json(
          {
            message:
              "Events with confirmed registrations cannot return to draft",
          },
          { status: 409 },
        );
      }

      if (
        status === "COMPLETED" &&
        (new Date(existingRows[0].end_at).getTime() > Date.now() ||
          end.getTime() > Date.now())
      ) {
        await connection.rollback();

        return NextResponse.json(
          {
            message: "The event cannot be completed before its end time",
          },
          { status: 409 },
        );
      }

      if (parsedCapacity < bookedParticipants) {
        await connection.rollback();

        return NextResponse.json(
          {
            message: `Capacity cannot be lower than ${bookedParticipants} registered participants`,
          },
          { status: 409 },
        );
      }

      await connection.query<ResultSetHeader>(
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
      AND is_active = TRUE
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

      if (status === "CANCELLED") {
        await connection.query<ResultSetHeader>(
          `
    UPDATE event_registrations
    SET status = 'CANCELLED'
    WHERE event_id = ?
      AND status = 'CONFIRMED'
    `,
          [eventId],
        );
      }

      await connection.commit();

      return NextResponse.json({
        message: "Event updated successfully",
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to update event");
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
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
      return NextResponse.json(
        {
          message: "Use the event update endpoint to change event status",
        },
        { status: 400 },
      );
    }

    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      const [eventRows] = await connection.query<RowDataPacket[]>(
        `
      SELECT id, status
      FROM events
      WHERE id = ?
        AND business_id = ?
        AND is_active = TRUE
      FOR UPDATE
      `,
        [eventId, auth.businessId],
      );

      if (eventRows.length === 0) {
        await connection.rollback();

        return NextResponse.json(
          { message: "Event not found" },
          { status: 404 },
        );
      }

      if (eventRows[0].status === "COMPLETED") {
        await connection.rollback();

        return NextResponse.json(
          {
            message: "Completed events cannot be deleted",
          },
          { status: 400 },
        );
      }

      const [registrationRows] = await connection.query<RowDataPacket[]>(
        `
      SELECT COUNT(*) AS registration_count
      FROM event_registrations
      WHERE event_id = ?
      `,
        [eventId],
      );

      const registrationCount = Number(registrationRows[0].registration_count);

      if (registrationCount > 0) {
        await connection.rollback();

        return NextResponse.json(
          {
            message:
              "Events with registrations cannot be deleted. Cancel the event instead.",
          },
          { status: 409 },
        );
      }

      await connection.query<ResultSetHeader>(
        `
    UPDATE events
    SET is_active = FALSE
    WHERE id = ?
      AND business_id = ?
      AND is_active = TRUE
    `,
        [eventId, auth.businessId],
      );

      await connection.commit();

      return NextResponse.json({
        message: "Event deleted successfully",
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to update event");
  }
}
