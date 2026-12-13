import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";

import { NextResponse } from "next/server";

import { getAuthUser, requireActiveUser } from "@/lib/auth";

import pool from "@/lib/db";
import { mapDomainError } from "@/lib/booking/http";

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{
      id: string;
      registrationId: string;
    }>;
  },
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
        {
          message: "Only the owner can cancel registrations",
        },
        { status: 403 },
      );
    }

    const { id, registrationId } = await context.params;

    const eventId = Number(id);
    const parsedRegistrationId = Number(registrationId);

    if (
      !Number.isInteger(eventId) ||
      eventId <= 0 ||
      !Number.isInteger(parsedRegistrationId) ||
      parsedRegistrationId <= 0
    ) {
      return NextResponse.json({ message: "Invalid ID" }, { status: 400 });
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
            message: "Completed event registrations cannot be cancelled",
          },
          { status: 409 },
        );
      }

      const [result] = await connection.query<ResultSetHeader>(
        `
          UPDATE event_registrations
          SET status = 'CANCELLED'
          WHERE id = ?
            AND event_id = ?
            AND status = 'CONFIRMED'
          `,
        [parsedRegistrationId, eventId],
      );

      if (result.affectedRows === 0) {
        await connection.rollback();

        return NextResponse.json(
          {
            message: "Registration not found or already cancelled",
          },
          { status: 404 },
        );
      }

      await connection.commit();

      return NextResponse.json({
        message: "Registration cancelled successfully",
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to cancel registration");
  }
}

export async function PUT(
  request: Request,
  context: {
    params: Promise<{
      id: string;
      registrationId: string;
    }>;
  },
) {
  try {
    const auth = await getAuthUser(request);
    await requireActiveUser(auth);

    if (auth.businessId == null || auth.role !== "OWNER") {
      return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    }

    const { id, registrationId } = await context.params;

    const eventId = Number(id);
    const parsedRegistrationId = Number(registrationId);

    if (
      !Number.isInteger(eventId) ||
      eventId <= 0 ||
      !Number.isInteger(parsedRegistrationId) ||
      parsedRegistrationId <= 0
    ) {
      return NextResponse.json({ message: "Invalid ID" }, { status: 400 });
    }

    const body = await request.json();

    const participantCount = Number(body.participantCount);
    const notes = body.notes;

    if (!Number.isInteger(participantCount) || participantCount <= 0) {
      return NextResponse.json(
        { message: "Invalid participant count" },
        { status: 400 },
      );
    }

    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      const [eventRows] = await connection.query<RowDataPacket[]>(
        `
          SELECT
            id,
            capacity,
            status,
            (end_at <= NOW()) AS has_ended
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

      const event = eventRows[0];

      if (event.status !== "PUBLISHED" || Number(event.has_ended) === 1) {
        await connection.rollback();

        return NextResponse.json(
          { message: "This event cannot accept registration changes" },
          { status: 409 },
        );
      }

      const [registrationRows] = await connection.query<RowDataPacket[]>(
        `
          SELECT
            id,
            participant_count,
            price_per_person
          FROM event_registrations
          WHERE id = ?
            AND event_id = ?
            AND status = 'CONFIRMED'
          FOR UPDATE
          `,
        [parsedRegistrationId, eventId],
      );

      if (registrationRows.length === 0) {
        await connection.rollback();

        return NextResponse.json(
          { message: "Registration not found" },
          { status: 404 },
        );
      }

      const registration = registrationRows[0];

      const [capacityRows] = await connection.query<RowDataPacket[]>(
        `
          SELECT
            COALESCE(SUM(participant_count), 0)
              AS booked_participants
          FROM event_registrations
          WHERE event_id = ?
            AND status = 'CONFIRMED'
            AND id <> ?
          `,
        [eventId, parsedRegistrationId],
      );

      const bookedParticipants = Number(capacityRows[0].booked_participants);

      const availableSpots = Number(event.capacity) - bookedParticipants;

      if (participantCount > availableSpots) {
        await connection.rollback();

        return NextResponse.json(
          {
            message: `Maximum ${availableSpots} participants allowed for this registration`,
          },
          { status: 409 },
        );
      }

      const totalPrice =
        Number(registration.price_per_person) * participantCount;

      await connection.query<ResultSetHeader>(
        `
        UPDATE event_registrations
        SET
          participant_count = ?,
          total_price = ?,
          notes = ?
        WHERE id = ?
          AND event_id = ?
          AND status = 'CONFIRMED'
        `,
        [
          participantCount,
          totalPrice,
          notes?.toString().trim() || null,
          parsedRegistrationId,
          eventId,
        ],
      );

      await connection.commit();

      return NextResponse.json({
        message: "Registration updated successfully",
        totalPrice,
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to update registration");
  }
}
