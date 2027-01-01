export type BookingErrorCode =
  | "INVALID_TIME"
  | "NEXT_DAY"
  | "INVALID_SERVICE"
  | "INVALID_DURATION"
  | "STAFF_NOT_FOUND"
  | "CUSTOMER_NOT_FOUND"
  | "APPOINTMENT_NOT_FOUND"
  | "SERVICE_NOT_FOUND"
  | "SERVICE_NOT_ASSIGNED"
  | "BUSINESS_HOURS_NOT_CONFIGURED"
  | "BUSINESS_CLOSED"
  | "STAFF_HOURS_NOT_CONFIGURED"
  | "STAFF_NOT_WORKING"
  | "NO_WORKING_WINDOW"
  | "OUTSIDE_STAFF_HOURS"
  | "TIME_OFF"
  | "CONFLICT"
  | "INVALID_PARTICIPANT_COUNT"
  | "SLOT_UNAVAILABLE"
  | "BUSINESS_NOT_AVAILABLE"
  | "INVALID_BOOKING_ANSWERS"
  | "BOOKING_FORM_CHANGED";

export class BookingError extends Error {
  code: BookingErrorCode;
  status: 400 | 404 | 409;

  constructor(
    code: BookingErrorCode,
    message: string,
    status: 400 | 404 | 409,
  ) {
    super(message);
    this.name = "BookingError";
    this.code = code;
    this.status = status;
  }
}

export function isBookingError(error: unknown): error is BookingError {
  return error instanceof BookingError;
}

