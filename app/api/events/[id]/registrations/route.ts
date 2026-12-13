import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";

import { getAuthUser, requireActiveUser } from "@/lib/auth";
import pool from "@/lib/db";
import { mapDomainError } from "@/lib/booking/http";

export async function GET(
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

    const { id } = await context.params;
    const eventId = Number(id);

    if (!Number.isInteger(eventId) || eventId <= 0) {
      return NextResponse.json(
        { message: "Invalid event ID" },
        { status: 400 },
      );
    }

    const [eventRows] = await pool.query<RowDataPacket[]>(
      `
      SELECT
        id,
        capacity,
        price
      FROM events
      WHERE id = ?
        AND business_id = ?
        AND is_active = TRUE
      `,
      [eventId, auth.businessId],
    );

    if (eventRows.length === 0) {
      return NextResponse.json({ message: "Event not found" }, { status: 404 });
    }

    const [registrationRows] = await pool.query<RowDataPacket[]>(
      `
      SELECT
        er.id,
        er.event_id,
        er.customer_id,
        er.participant_count,
        er.price_per_person,
        er.total_price,
        er.status,
        er.notes,
        er.created_at,

        c.first_name,
        c.last_name,
        c.phone,
        c.email

      FROM event_registrations er

      JOIN customers c
        ON c.id = er.customer_id

      WHERE er.event_id = ?
        AND er.status = 'CONFIRMED'

      ORDER BY er.created_at ASC
      `,
      [eventId],
    );

    const bookedParticipants = registrationRows.reduce(
      (total, registration) => total + Number(registration.participant_count),
      0,
    );

    const capacity = Number(eventRows[0].capacity);

    return NextResponse.json({
      capacity,
      bookedParticipants,
      remainingSpots: Math.max(capacity - bookedParticipants, 0),
      registrations: registrationRows,
    });
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to load event registrations");
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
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

    if (auth.role !== "OWNER") {
      return NextResponse.json(
        { message: "Only the owner can register customers" },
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

    const { customerId, participantCount, notes } = body;

    const requestedParticipants = Number(participantCount);

    if (
      !customerId ||
      !Number.isInteger(requestedParticipants) ||
      requestedParticipants <= 0
    ) {
      return NextResponse.json(
        { message: "Invalid registration data" },
        { status: 400 },
      );
    }

    await connection.beginTransaction();

    const [eventRows] = await connection.query<
      (RowDataPacket & {
        id: number;
        capacity: number;
        price: number;
        status: string;
        has_ended: number;
      })[]
    >(
      `
    SELECT
  id,
  capacity,
  price,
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

      return NextResponse.json({ message: "Event not found" }, { status: 404 });
    }

    const event = eventRows[0];

    if (event.status !== "PUBLISHED") {
      await connection.rollback();

      return NextResponse.json(
        {
          message: "Only published events can accept registrations",
        },
        { status: 409 },
      );
    }

    if (Number(event.has_ended) === 1) {
      await connection.rollback();

      return NextResponse.json(
        {
          message: "This event has already ended",
        },
        { status: 409 },
      );
    }

    const [customerRows] = await connection.query<RowDataPacket[]>(
      `
      SELECT id
FROM customers
WHERE id = ?
  AND business_id = ?
  AND is_active = TRUE
        `,
      [customerId, auth.businessId],
    );

    if (customerRows.length === 0) {
      await connection.rollback();

      return NextResponse.json(
        { message: "Customer not found" },
        { status: 404 },
      );
    }

    const [capacityRows] = await connection.query<RowDataPacket[]>(
      `
        SELECT
          COALESCE(
            SUM(participant_count),
            0
          ) AS booked_participants
        FROM event_registrations
        WHERE event_id = ?
          AND status = 'CONFIRMED'
        `,
      [eventId],
    );

    const bookedParticipants = Number(capacityRows[0].booked_participants);

    const remainingSpots = Number(event.capacity) - bookedParticipants;

    if (requestedParticipants > remainingSpots) {
      await connection.rollback();

      return NextResponse.json(
        {
          message: `Only ${remainingSpots} spots remaining`,
        },
        { status: 400 },
      );
    }

    const pricePerPerson = Number(event.price);

    const totalPrice = pricePerPerson * requestedParticipants;

    const [result] = await connection.query<ResultSetHeader>(
      `
        INSERT INTO event_registrations (
          event_id,
          customer_id,
          participant_count,
          price_per_person,
          total_price,
          notes
        )
        VALUES (?, ?, ?, ?, ?, ?)
        `,
      [
        eventId,
        Number(customerId),
        requestedParticipants,
        pricePerPerson,
        totalPrice,
        notes?.toString().trim() || null,
      ],
    );

    await connection.commit();

    return NextResponse.json(
      {
        message: "Event registration created successfully",
        registrationId: result.insertId,
        totalPrice,
      },
      { status: 201 },
    );
  } catch (error: unknown) {
    try {
      await connection.rollback();
    } catch {}

    return mapDomainError(error, "Failed to create event registration");
  } finally {
    connection.release();
  }
}
