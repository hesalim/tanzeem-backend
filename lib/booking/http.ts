import { NextResponse } from "next/server";
import { isBookingError, type BookingError } from "@/lib/booking/errors";

export function bookingErrorResponse(
  error: BookingError,
  message = error.message,
) {
  return NextResponse.json({ message }, { status: error.status });
}

export function mapDomainError(error: unknown, fallbackMessage: string) {
  if (isBookingError(error)) {
    return bookingErrorResponse(error);
  }

  const message = error instanceof Error ? error.message : "";

  if (message === "UNAUTHORIZED") {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  if (message === "FORBIDDEN") return Response.json({message:"Access denied"},{status:403});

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

  console.error(fallbackMessage, error);

  return NextResponse.json({ message: fallbackMessage }, { status: 500 });
}

export function publicBookingErrorResponse(error: unknown) {
  if (!isBookingError(error)) {
    return null;
  }

  let message = error.message;

  switch (error.code) {
    case "SERVICE_NOT_FOUND":
    case "SERVICE_NOT_ASSIGNED":
      message = "This service is not available for this team member";
      break;
    case "TIME_OFF":
      message = "This team member is unavailable during this time";
      break;
    case "CONFLICT":
      message =
        "This time is no longer available. Please choose another time.";
      break;
    case "OUTSIDE_STAFF_HOURS":
    case "NO_WORKING_WINDOW":
    case "SLOT_UNAVAILABLE":
      message =
        "The selected time is outside this team member's working hours";
      break;
    case "STAFF_HOURS_NOT_CONFIGURED":
      message =
        "Working hours have not been configured for this team member";
      break;
    default:
      break;
  }

  return bookingErrorResponse(error, message);
}

