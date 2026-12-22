import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { getAuthUser, requireActiveUser, requireOwner } from "@/lib/auth";

export async function PUT(
  request: Request,
  context: {
    params: Promise<{ id: string }>;
  },
) {
  try {
    const auth = getAuthUser(request);

    await requireActiveUser(auth);
    requireOwner(auth);

    if (auth.businessId == null) {
      return NextResponse.json(
        { message: "Business setup is required" },
        { status: 403 },
      );
    }

    const { id } = await context.params;
    const body = await request.json();

    const {
      name,
      description,
      price,
      duration_minutes,
      booking_type,
      max_participants,
      session_type: requestedSessionType,
    } = body;

    if (!name || price == null || duration_minutes == null || !booking_type) {
      return NextResponse.json(
        {
          message: "Name, price, duration and booking type are required",
        },
        { status: 400 },
      );
    }

    if (!["INDIVIDUAL", "GROUP", "COUPLE"].includes(booking_type)) {
      return NextResponse.json(
        {
          message: "Invalid booking type",
        },
        { status: 400 },
      );
    }

    const [existing]: any = await pool.query(
      "SELECT session_type, max_participants FROM services WHERE id = ? AND business_id = ? AND is_active = TRUE",
      [id, auth.businessId],
    );
    if (!existing.length) {
      return NextResponse.json({ message: "Service not found" }, { status: 404 });
    }
    const session_type = requestedSessionType === undefined
      ? existing[0].session_type : requestedSessionType;
    if (requestedSessionType === undefined && session_type === "PUBLIC") {
      // Older clients cannot edit public service settings safely.
      return NextResponse.json({ message: "Update the app to edit public services" }, { status: 400 });
    }

    if (!["PRIVATE", "PUBLIC"].includes(session_type)) {
      return NextResponse.json({ message: "Invalid session type" }, { status: 400 });
    }

    let normalizedMaxParticipants: number | null = null;
    if (booking_type === "GROUP" || session_type === "PUBLIC") {
      const capacity = Number(max_participants);
      if (!Number.isInteger(capacity) || capacity < (booking_type === "COUPLE" ? 2 : 1) || capacity > 2147483647) {
        return NextResponse.json({ message: "Invalid maximum participants" }, { status: 400 });
      }
      normalizedMaxParticipants = capacity;
    } else if (booking_type === "COUPLE") {
      normalizedMaxParticipants = 2;
    }
    const [result]: any = await pool.query(
      `
      UPDATE services
      SET
        name = ?,
        description = ?,
        price = ?,
        duration_minutes = ?,
        booking_type = ?,
        session_type = ?,
        max_participants = ?
      WHERE id = ?
        AND business_id = ?
        AND is_active = TRUE
      `,
      [
        name.trim(),
        description?.trim() || null,
        price,
        duration_minutes,
        booking_type,
        session_type,
        normalizedMaxParticipants,
        id,
        auth.businessId,
      ],
    );

    if (result.affectedRows === 0) {
      return NextResponse.json(
        { message: "Service not found" },
        { status: 404 },
      );
    }

    return NextResponse.json({
      message: "Service updated successfully",
    });
  } catch (error: any) {
    if (error.message === "UNAUTHORIZED") {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    if (error.message === "ACCOUNT_INACTIVE") {
      return NextResponse.json(
        { message: "This account is inactive" },
        { status: 403 },
      );
    }

    if (error.message === "STAFF_ACCOUNT_NOT_LINKED") {
      return NextResponse.json(
        { message: "Staff account is not linked correctly" },
        { status: 403 },
      );
    }

    if (error.message === "FORBIDDEN") {
      return NextResponse.json(
        { message: "Owner access required" },
        { status: 403 },
      );
    }

    console.error("PUT service error:", error);

    return NextResponse.json(
      { message: "Failed to update service" },
      { status: 500 },
    );
  }
}

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{ id: string }>;
  },
) {
  try {
    const auth = getAuthUser(request);

    await requireActiveUser(auth);
    requireOwner(auth);

    if (auth.businessId == null) {
      return NextResponse.json(
        { message: "Business setup is required" },
        { status: 403 },
      );
    }

    const { id } = await context.params;

    const [result]: any = await pool.query(
      `
      UPDATE services
      SET
        is_active = FALSE
      WHERE id = ?
        AND business_id = ?
        AND is_active = TRUE
      `,
      [id, auth.businessId],
    );

    if (result.affectedRows === 0) {
      return NextResponse.json(
        { message: "Service not found" },
        { status: 404 },
      );
    }

    return NextResponse.json({
      message: "Service deleted successfully",
    });
  } catch (error: any) {
    if (error.message === "UNAUTHORIZED") {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    if (error.message === "ACCOUNT_INACTIVE") {
      return NextResponse.json(
        { message: "This account is inactive" },
        { status: 403 },
      );
    }

    if (error.message === "STAFF_ACCOUNT_NOT_LINKED") {
      return NextResponse.json(
        { message: "Staff account is not linked correctly" },
        { status: 403 },
      );
    }

    if (error.message === "FORBIDDEN") {
      return NextResponse.json(
        { message: "Owner access required" },
        { status: 403 },
      );
    }

    console.error("PATCH service error:", error);

    return NextResponse.json(
      { message: "Failed to delete service" },
      { status: 500 },
    );
  }
}
