import type { RowDataPacket } from "mysql2/promise";
import { BookingError } from "@/lib/booking/errors";
import {
  evaluateRequestedSlot,
  loadScheduleContext,
  sessionAvailability,
  type SlotRejectionCode,
} from "@/lib/scheduling/schedule";
import { queryRows, type SqlExecutor } from "@/lib/scheduling/sql";
import {
  addMinutesToDate,
  formatMysqlDateTime,
  parseNaiveDateTime,
} from "@/lib/scheduling/time";

export type ValidatedBookingService = {
  serviceId: number;
  price: number;
  durationMinutes: number;
  bookingType: "INDIVIDUAL" | "GROUP" | "COUPLE";
  sessionType: "PRIVATE" | "PUBLIC";
  maxParticipants: number | null;
};

export type ValidatedIndividualBooking = {
  businessId: number;
  staffId: number;
  date: string;
  startMinutes: number;
  durationMinutes: number;
  totalPrice: number;
  startAt: string;
  endAt: string;
  services: ValidatedBookingService[];
  sessionType: "PRIVATE" | "PUBLIC";
  maxParticipants: number | null;
};

type ServiceRow = RowDataPacket & {
  id: number;
  price: number | string;
  duration_minutes: number | string;
  booking_type: "INDIVIDUAL" | "GROUP" | "COUPLE";
  session_type: "PRIVATE" | "PUBLIC";
  max_participants: number | null;
};

type AssignmentRow = RowDataPacket & {
  service_id: number;
};

function scheduleError(
  code: SlotRejectionCode,
  timeOffReason?: string | null,
): BookingError {
  switch (code) {
    case "BUSINESS_HOURS_NOT_CONFIGURED":
      return new BookingError(
        "BUSINESS_HOURS_NOT_CONFIGURED",
        "Business hours have not been configured for this day",
        409,
      );
    case "BUSINESS_CLOSED":
      return new BookingError(
        "BUSINESS_CLOSED",
        "The business is closed on this day",
        409,
      );
    case "STAFF_HOURS_NOT_CONFIGURED":
      return new BookingError(
        "STAFF_HOURS_NOT_CONFIGURED",
        "Working hours have not been configured for this team member on this day",
        409,
      );
    case "STAFF_NOT_WORKING":
      return new BookingError(
        "STAFF_NOT_WORKING",
        "This team member is not working on this day",
        409,
      );
    case "NO_WORKING_WINDOW":
    case "OUTSIDE_STAFF_HOURS":
      return new BookingError(
        "OUTSIDE_STAFF_HOURS",
        "The selected time is outside this team member's working hours",
        409,
      );
    case "TIME_OFF":
      return new BookingError(
        "TIME_OFF",
        timeOffReason
          ? `This team member is unavailable during this time: ${timeOffReason}`
          : "This team member is unavailable during this time",
        409,
      );
    case "CONFLICT":
      return new BookingError(
        "CONFLICT",
        "This team member already has an appointment during this time",
        409,
      );
    default:
      return new BookingError(
        "SLOT_UNAVAILABLE",
        "The selected time is not available",
        409,
      );
  }
}

export async function resolveAssignedServices(
  executor: SqlExecutor,
  businessId: number,
  staffId: number,
  serviceIds: number[],
): Promise<ValidatedBookingService[]> {
  if (
    serviceIds.length === 0 ||
    serviceIds.some((id) => !Number.isInteger(id) || id <= 0)
  ) {
    throw new BookingError("INVALID_SERVICE", "Invalid service", 400);
  }

  const uniqueIds = [...new Set(serviceIds)];
  if (uniqueIds.length !== serviceIds.length) throw new BookingError("INVALID_SERVICE", "Duplicate services are not allowed", 400);
  const placeholders = uniqueIds.map(() => "?").join(", ");

  const staffRows = await queryRows<RowDataPacket>(
    executor,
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
    throw new BookingError("STAFF_NOT_FOUND", "Team member not found", 404);
  }

  const serviceRows = await queryRows<ServiceRow>(
    executor,
    `
      SELECT
  id,
  price,
  duration_minutes,
  booking_type, session_type, max_participants
FROM services
      WHERE business_id = ?
        AND is_active = TRUE
        AND id IN (${placeholders})
    `,
    [businessId, ...uniqueIds],
  );

  if (serviceRows.length !== uniqueIds.length) {
    throw new BookingError(
      "SERVICE_NOT_FOUND",
      "One or more services were not found",
      400,
    );
  }

  const assignmentRows = await queryRows<AssignmentRow>(
    executor,
    `
      SELECT service_id
      FROM staff_services
      WHERE staff_id = ?
        AND service_id IN (${placeholders})
    `,
    [staffId, ...uniqueIds],
  );

  const assignedIds = new Set(
    assignmentRows.map((row) => Number(row.service_id)),
  );

  if (uniqueIds.some((id) => !assignedIds.has(id))) {
    throw new BookingError(
      "SERVICE_NOT_ASSIGNED",
      "One or more services are not assigned to this team member",
      400,
    );
  }

  const byId = new Map(
    serviceRows.map((row) => [
      Number(row.id),
      {
        serviceId: Number(row.id),
        price: Number(row.price),
        durationMinutes: Number(row.duration_minutes),
        bookingType: row.booking_type,
        sessionType: row.session_type,
        maxParticipants: row.max_participants == null ? null : Number(row.max_participants),
      },
    ]),
  );

  return serviceIds.map((serviceId) => {
    const service = byId.get(serviceId);

    if (!service || service.durationMinutes <= 0) {
      throw new BookingError(
        "INVALID_DURATION",
        "Invalid service duration",
        400,
      );
    }

    return service;
  });
}

export async function validateIndividualBooking(
  executor: SqlExecutor,
  input: {
    businessId: number;
    staffId: number;
    serviceIds: number[];
    startAt: string;
    participantCount?: number;
    excludeAppointmentId?: number | null;
  },
): Promise<ValidatedIndividualBooking> {
  const parsedStart = parseNaiveDateTime(input.startAt);

  if (!parsedStart) {
    throw new BookingError("INVALID_TIME", "Invalid appointment time", 400);
  }

  const services = await resolveAssignedServices(
    executor,
    input.businessId,
    input.staffId,
    input.serviceIds,
  );

  const durationMinutes = services.reduce(
    (total, service) => total + service.durationMinutes,
    0,
  );
  const participantCount = input.participantCount ?? 1;

  if (!Number.isInteger(participantCount) || participantCount <= 0) {
    throw new BookingError(
      "INVALID_PARTICIPANT_COUNT",
      "Participant count must be a positive integer",
      400,
    );
  }

  const publicService = services.find(s => s.sessionType === "PUBLIC");
  if (services.length > 1 && services.some(s => s.sessionType === "PUBLIC" || s.bookingType !== "INDIVIDUAL")) {
    throw new BookingError("INVALID_SERVICE", "Public, group and couple bookings must contain one service", 400);
  }

  if (publicService && (!Number.isInteger(publicService.maxParticipants) || publicService.maxParticipants! < 1)) {
    throw new BookingError("INVALID_PARTICIPANT_COUNT", "Public service has no valid capacity", 400);
  }

  let totalPrice = 0;

  for (const service of services) {
    if (service.bookingType === "COUPLE") {
      if (participantCount !== 2) {
        throw new BookingError(
          "INVALID_PARTICIPANT_COUNT",
          "Couple services require exactly 2 participants",
          400,
        );
      }

      totalPrice += service.price;
      continue;
    }

    if (service.bookingType === "GROUP") {
      if (!publicService && (!service.maxParticipants || participantCount > service.maxParticipants)) {
        throw new BookingError("INVALID_PARTICIPANT_COUNT", "Participant count exceeds service capacity", 400);
      }
      totalPrice += service.price * participantCount;
      continue;
    }

    if (participantCount !== 1) {
      throw new BookingError(
        "INVALID_PARTICIPANT_COUNT",
        "Individual services require exactly 1 participant",
        400,
      );
    }

    totalPrice += service.price;
  }

  if (durationMinutes <= 0) {
    throw new BookingError("INVALID_DURATION", "Invalid service duration", 400);
  }

  const end = addMinutesToDate(
    parsedStart.date,
    parsedStart.totalMinutes,
    durationMinutes,
  );

  if (end.crossesMidnight) {
    throw new BookingError(
      "NEXT_DAY",
      "Appointments cannot continue into the next day",
      400,
    );
  }

  const context = await loadScheduleContext(executor, {
    businessId: input.businessId,
    staffId: input.staffId,
    date: parsedStart.date,
    excludeAppointmentId: input.excludeAppointmentId,
    ...(publicService ? { publicSession: { serviceId: publicService.serviceId, capacity: publicService.maxParticipants!, participantCount } } : {}),
  });

  const evaluation = evaluateRequestedSlot(
    context,
    parsedStart.totalMinutes,
    durationMinutes,
  );

  if (!evaluation.ok) {
    throw scheduleError(evaluation.code, evaluation.timeOffReason);
  }

  return {
    businessId: input.businessId,
    staffId: input.staffId,
    date: parsedStart.date,
    startMinutes: parsedStart.totalMinutes,
    durationMinutes,
    totalPrice,
    startAt: formatMysqlDateTime(parsedStart.date, parsedStart.totalMinutes),
    endAt: formatMysqlDateTime(end.date, end.minutes),
    services,
    sessionType: publicService ? "PUBLIC" : "PRIVATE",
    maxParticipants: publicService ? sessionAvailability(context, { start: parsedStart.totalMinutes, end: end.minutes }).capacity : (services.length === 1 ? services[0].maxParticipants : null),
  };
}
