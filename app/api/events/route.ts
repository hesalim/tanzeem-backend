import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextResponse } from "next/server";

import { getAuthUser, requireActiveUser } from "@/lib/auth";
import pool from "@/lib/db";
import { mapDomainError } from "@/lib/booking/http";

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

    const [rows] = await pool.query<RowDataPacket[]>(
      `
      SELECT
        id,
        business_id,
        name,
        description,
        start_at,
        end_at,
        location,
        capacity,
        price,
        status,
        is_active,
        created_at,
        updated_at
      FROM events
      WHERE business_id = ?
        AND is_active = TRUE
      ORDER BY start_at ASC
      `,
      [auth.businessId],
    );

    return NextResponse.json(rows);
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to load events");
  }
}

export async function POST(request: Request) {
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
        { message: "Only the owner can create events" },
        { status: 403 },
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

    const allowedStatuses = ["DRAFT", "PUBLISHED", "CANCELLED", "COMPLETED"];

    const normalizedStatus = status ?? "DRAFT";

    if (!allowedStatuses.includes(normalizedStatus)) {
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

    const [result] = await pool.query<ResultSetHeader>(
      `
      INSERT INTO events (
        business_id,
        name,
        description,
        start_at,
        end_at,
        location,
        capacity,
        price,
        status
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        auth.businessId,
        String(name).trim(),
        description?.toString().trim() || null,
        start,
        end,
        location?.toString().trim() || null,
        parsedCapacity,
        parsedPrice,
        normalizedStatus,
      ],
    );

    return NextResponse.json(
      {
        message: "Event created successfully",
        eventId: result.insertId,
      },
      { status: 201 },
    );
  } catch (error: unknown) {
    return mapDomainError(error, "Failed to create event");
  }
}
