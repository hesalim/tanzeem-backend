import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { getAuthUser, requireOwner, requireActiveUser } from "@/lib/auth";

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

    const [rows] = await pool.query(
      `
   SELECT
  id,
  business_id,
  name,
  description,
  price,
  duration_minutes,
  booking_type,
  max_participants,
  requires_deposit,
  deposit_amount,
  is_active
FROM services
      WHERE business_id = ?
        AND is_active = TRUE
      ORDER BY name
      `,
      [auth.businessId],
    );

    return NextResponse.json(rows);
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

    console.error("GET services error:", error);

    return NextResponse.json(
      { message: "Failed to load services" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await getAuthUser(request);

    await requireActiveUser(auth);

    requireOwner(auth);

    if (auth.businessId == null) {
      return NextResponse.json(
        { message: "Business setup is required" },
        { status: 403 },
      );
    }

    const body = await request.json();
    const {
      name,
      description,
      price,
      duration_minutes,
      booking_type,
      max_participants,
      requires_deposit = false,
      deposit_amount = 0,
    } = body;

    if (
      typeof name !== "string" ||
      !name.trim() ||
      price == null ||
      !Number.isFinite(Number(price)) ||
      Number(price) < 0 ||
      !Number.isInteger(Number(duration_minutes)) ||
      Number(duration_minutes) <= 0 ||
      !booking_type
    ) {
      return NextResponse.json(
        {
          message: "Name, valid price, duration and booking type are required",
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

    if (
      booking_type === "GROUP" &&
      (!max_participants || max_participants <= 0)
    ) {
      return NextResponse.json(
        {
          message: "Maximum participants is required for group services",
        },
        { status: 400 },
      );
    }

    if (typeof requires_deposit !== "boolean") {
      return NextResponse.json(
        { message: "Invalid deposit configuration" },
        { status: 400 },
      );
    }

    const normalizedDepositAmount = requires_deposit
      ? Number(deposit_amount)
      : 0;

    if (
      requires_deposit &&
      (!Number.isFinite(Number(price)) ||
        !Number.isFinite(normalizedDepositAmount) ||
        normalizedDepositAmount <= 0 ||
        normalizedDepositAmount > Number(price))
    ) {
      return NextResponse.json(
        {
          message:
            "Deposit must be greater than zero and cannot exceed the service price",
        },
        { status: 400 },
      );
    }

    let normalizedMaxParticipants = null;

    if (booking_type === "GROUP") {
      normalizedMaxParticipants = max_participants;
    }

    if (booking_type === "COUPLE") {
      normalizedMaxParticipants = 2;
    }
    const [result]: any = await pool.query(
      `
  INSERT INTO services (
    business_id,
    name,
    description,
    price,
    duration_minutes,
    booking_type,
    max_participants,
    requires_deposit,
    deposit_amount,
    is_active
  )
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE)
  `,
      [
        auth.businessId,
        name.trim(),
        description?.trim() || null,
        price,
        duration_minutes,
        booking_type,
        normalizedMaxParticipants,
        requires_deposit,
        normalizedDepositAmount,
      ],
    );

    return NextResponse.json(
      {
        message: "Service created successfully",
        serviceId: result.insertId,
      },
      { status: 201 },
    );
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

    if (error.message === "FORBIDDEN") {
      return NextResponse.json(
        { message: "Owner access required" },
        { status: 403 },
      );
    }

    console.error("POST service error:", error);

    return NextResponse.json(
      { message: "Failed to create service" },
      { status: 500 },
    );
  }
}
