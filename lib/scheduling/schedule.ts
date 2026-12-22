import type { RowDataPacket } from "mysql2";
import {
  getMondayFirstDayOfWeek,
  getNextDate,
  minutesToTime,
  timeToMinutes,
} from "@/lib/scheduling/time";
import { queryRows, type SqlExecutor } from "@/lib/scheduling/sql";

export type AvailableSlot = {
  startTime: string;
  endTime: string;
  startAt: string;
  endAt: string;
  remainingParticipants?: number;
};

export const SLOT_INTERVAL_MINUTES = 5;

export type SlotUnavailabilityReason =
  | "BUSINESS_HOURS_NOT_CONFIGURED"
  | "BUSINESS_CLOSED"
  | "STAFF_HOURS_NOT_CONFIGURED"
  | "STAFF_NOT_WORKING"
  | "NO_WORKING_WINDOW";

export type MinutePeriod = {
  start: number;
  end: number;
};

export type TimeOffPeriod = MinutePeriod & {
  reason: string | null;
};

export type ScheduleContext = {
  date: string;
  availablePeriods: MinutePeriod[];
  appointmentPeriods: AppointmentPeriod[];
  excludedAppointment?: AppointmentPeriod;
  publicSession?: PublicSessionRequest;
  timeOffPeriods: TimeOffPeriod[];
  blockedPeriods: MinutePeriod[];
  reason?: SlotUnavailabilityReason;
};

type BusinessHoursRow = RowDataPacket & {
  is_open: number | boolean;
  open_time: string | null;
  close_time: string | null;
};

type StaffAvailabilityRow = RowDataPacket & {
  is_working: number | boolean;
  start_time: string | null;
  end_time: string | null;
};

export type PublicSessionRequest = {
  serviceId: number;
  capacity: number;
  participantCount: number;
};

export type AppointmentPeriod = MinutePeriod & {
  id: number;
  sessionType: "PRIVATE" | "PUBLIC";
  serviceId: number | null;
  capacity: number | null;
  participantCount: number;
};

type AppointmentRangeRow = RowDataPacket & {
  start_minute: number | string;
  end_minute: number | string;
};

type TimeOffRangeRow = AppointmentRangeRow & {
  reason: string | null;
};

function toMinutePeriod(row: AppointmentRangeRow): MinutePeriod | null {
  const start = Number(row.start_minute);
  const end = Number(row.end_minute);

  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return null;
  }

  return { start, end };
}

export function periodsOverlap(left: MinutePeriod, right: MinutePeriod) {
  return left.start < right.end && left.end > right.start;
}

export function fitsWorkingPeriod(
  period: MinutePeriod,
  availablePeriods: MinutePeriod[],
) {
  return availablePeriods.some(
    (available) =>
      period.start >= available.start && period.end <= available.end,
  );
}

export async function loadScheduleContext(
  executor: SqlExecutor,
  input: {
    businessId: number;
    staffId: number;
    date: string;
    excludeAppointmentId?: number | null;
    publicSession?: PublicSessionRequest;
  },
): Promise<ScheduleContext> {
  const { businessId, staffId, date } = input;
  const excludeAppointmentId =
    input.excludeAppointmentId != null && input.excludeAppointmentId > 0
      ? input.excludeAppointmentId
      : null;

  const empty = (reason: SlotUnavailabilityReason): ScheduleContext => ({
    date,
    availablePeriods: [],
    appointmentPeriods: [],
    timeOffPeriods: [],
    blockedPeriods: [],
    reason,
  });

  const dayOfWeek = getMondayFirstDayOfWeek(date);

  const businessHoursRows = await queryRows<BusinessHoursRow>(
    executor,
    `
      SELECT
        is_open,
        open_time,
        close_time
      FROM business_hours
      WHERE business_id = ?
        AND day_of_week = ?
      LIMIT 1
    `,
    [businessId, dayOfWeek],
  );

  if (businessHoursRows.length === 0) {
    return empty("BUSINESS_HOURS_NOT_CONFIGURED");
  }

  const businessHours = businessHoursRows[0];

  if (!businessHours.is_open) {
    return empty("BUSINESS_CLOSED");
  }

  if (businessHours.open_time == null || businessHours.close_time == null) {
    return empty("BUSINESS_HOURS_NOT_CONFIGURED");
  }

  const businessStart = timeToMinutes(businessHours.open_time);
  const businessEnd = timeToMinutes(businessHours.close_time);

  const availabilityRows = await queryRows<StaffAvailabilityRow>(
    executor,
    `
      SELECT
        is_working,
        start_time,
        end_time
      FROM staff_availability
      WHERE staff_id = ?
        AND day_of_week = ?
      ORDER BY start_time
    `,
    [staffId, dayOfWeek],
  );

  if (availabilityRows.length === 0) {
    return empty("STAFF_HOURS_NOT_CONFIGURED");
  }

  const workingPeriods = availabilityRows.filter(
    (row) => row.is_working && row.start_time != null && row.end_time != null,
  );

  if (workingPeriods.length === 0) {
    return empty("STAFF_NOT_WORKING");
  }

  const availablePeriods: MinutePeriod[] = [];

  for (const period of workingPeriods) {
    const staffStart = timeToMinutes(period.start_time as string);
    const staffEnd = timeToMinutes(period.end_time as string);
    const availableStart = Math.max(businessStart, staffStart);
    const availableEnd = Math.min(businessEnd, staffEnd);

    if (availableEnd > availableStart) {
      availablePeriods.push({
        start: availableStart,
        end: availableEnd,
      });
    }
  }

  if (availablePeriods.length === 0) {
    return empty("NO_WORKING_WINDOW");
  }

  const nextDate = getNextDate(date);
  const dayStart = `${date} 00:00:00`;
  const nextDayStart = `${nextDate} 00:00:00`;

  const appointmentRows = await queryRows<AppointmentRangeRow & {
    id: number; session_type: "PRIVATE" | "PUBLIC"; service_id: number | null;
    max_participants: number | null; participant_count: number;
  }>(
    executor,
    `
      SELECT
        TIMESTAMPDIFF(MINUTE, ?, start_at) AS start_minute,
        TIMESTAMPDIFF(MINUTE, ?, end_at) AS end_minute,
        id, session_type, max_participants, participant_count,
        (SELECT CASE WHEN COUNT(*) = 1 THEN MIN(aps.service_id) END
         FROM appointment_services aps WHERE aps.appointment_id = appointments.id) AS service_id
      FROM appointments
      WHERE business_id = ?
        AND staff_id = ?
        AND status NOT IN ('CANCELLED', 'EXPIRED')
        AND (status <> 'PENDING_DEPOSIT' OR reservation_expires_at IS NULL OR reservation_expires_at > NOW())
        AND start_at < ?
        AND end_at > ?
    `,
    [
      dayStart,
      dayStart,
      businessId,
      staffId,
      nextDayStart,
      dayStart,
    ],
  );

  const timeOffRows = await queryRows<TimeOffRangeRow>(
    executor,
    `
      SELECT
        TIMESTAMPDIFF(
          MINUTE,
          ?,
          GREATEST(start_at, ?)
        ) AS start_minute,
        TIMESTAMPDIFF(
          MINUTE,
          ?,
          LEAST(end_at, ?)
        ) AS end_minute,
        reason
      FROM staff_time_off
      WHERE staff_id = ?
        AND start_at < ?
        AND end_at > ?
    `,
    [dayStart, dayStart, dayStart, nextDayStart, staffId, nextDayStart, dayStart],
  );

  const allAppointments: AppointmentPeriod[] = appointmentRows.flatMap((row) => {
    const period = toMinutePeriod(row);
    return period ? [{
      ...period, id: Number(row.id), sessionType: row.session_type,
      serviceId: row.service_id == null ? null : Number(row.service_id),
      capacity: row.max_participants == null ? null : Number(row.max_participants),
      participantCount: Number(row.participant_count),
    }] : [];
  });
  const appointmentPeriods = allAppointments.filter(a => a.id !== excludeAppointmentId);
  const excludedAppointment = allAppointments.find(a => a.id === excludeAppointmentId);

  const timeOffPeriods: TimeOffPeriod[] = timeOffRows.flatMap((row) => {
    const period = toMinutePeriod(row);
    if (!period) {
      return [];
    }

    return [
      {
        ...period,
        reason: row.reason,
      },
    ];
  });

  return {
    date,
    availablePeriods,
    appointmentPeriods,
    timeOffPeriods,
    blockedPeriods: [...appointmentPeriods, ...timeOffPeriods],
    excludedAppointment,
    publicSession: input.publicSession,
  };
}

// The first active booking fixes the capacity of that exact public session.
export function sessionAvailability(context: ScheduleContext, requested: MinutePeriod) {
  const overlaps = context.appointmentPeriods.filter(a => periodsOverlap(a, requested));
  const session = context.publicSession;
  if (!session) return { ok: overlaps.length === 0, capacity: null, remaining: null };
  const matches = (a: AppointmentPeriod) =>
    a.sessionType === "PUBLIC" && a.serviceId === session.serviceId &&
    a.start === requested.start && a.end === requested.end &&
    a.capacity != null && Number.isInteger(a.capacity) && a.capacity > 0;
  if (overlaps.some(a => !matches(a))) return { ok: false, capacity: null, remaining: 0 };
  const anchors = [...overlaps];
  if (context.excludedAppointment && matches(context.excludedAppointment)) {
    anchors.push(context.excludedAppointment);
  }
  const capacity = anchors.length ? Math.min(...anchors.map(a => a.capacity!)) : session.capacity;
  const remaining = Math.max(0, capacity - overlaps.reduce((sum, a) => sum + a.participantCount, 0));
  return { ok: remaining >= session.participantCount, capacity, remaining };
}

export function generateSlotStartMinutes(
  context: ScheduleContext,
  durationMinutes: number,
) {
  const candidateStarts = new Set<number>();

  for (const period of context.availablePeriods) {
    for (
      let slotStart = period.start;
      slotStart + durationMinutes <= period.end;
      slotStart += SLOT_INTERVAL_MINUTES
    ) {
      candidateStarts.add(slotStart);
    }
  }

  for (const appointment of context.appointmentPeriods) {
    if (context.publicSession) candidateStarts.add(appointment.start);
    const appointmentEnd = appointment.end;
    const fits = context.availablePeriods.some(
      (period) =>
        appointmentEnd >= period.start &&
        appointmentEnd + durationMinutes <= period.end,
    );

    if (fits) {
      candidateStarts.add(appointmentEnd);
    }
  }

  return [...candidateStarts].sort((a, b) => a - b).filter((slotStart) => {
    const requested = {
      start: slotStart,
      end: slotStart + durationMinutes,
    };

    return (
      fitsWorkingPeriod(requested, context.availablePeriods) &&
      !context.timeOffPeriods.some((blocked) => periodsOverlap(requested, blocked)) &&
      sessionAvailability(context, requested).ok
    );
  });
}

export function generateAvailableSlots(
  context: ScheduleContext,
  durationMinutes: number,
): AvailableSlot[] {
  return generateSlotStartMinutes(context, durationMinutes).map((slotStart) => {
    const slotEnd = slotStart + durationMinutes;
    const startTime = minutesToTime(slotStart);
    const endTime = minutesToTime(slotEnd);

    return {
      startTime,
      endTime,
      startAt: `${context.date}T${startTime}:00`,
      endAt: `${context.date}T${endTime}:00`,
      ...(context.publicSession ? { remainingParticipants: sessionAvailability(context, { start: slotStart, end: slotEnd }).remaining ?? 0 } : {}),
    };
  });
}

export type SlotRejectionCode =
  | SlotUnavailabilityReason
  | "OUTSIDE_STAFF_HOURS"
  | "TIME_OFF"
  | "CONFLICT"
  | "SLOT_UNAVAILABLE";

export function evaluateRequestedSlot(
  context: ScheduleContext,
  startMinutes: number,
  durationMinutes: number,
): { ok: true } | { ok: false; code: SlotRejectionCode; timeOffReason?: string | null } {
  if (context.reason) {
    return { ok: false, code: context.reason };
  }

  const requested = {
    start: startMinutes,
    end: startMinutes + durationMinutes,
  };

  const offered = generateSlotStartMinutes(context, durationMinutes);

  if (offered.includes(startMinutes)) {
    return { ok: true };
  }

  if (!fitsWorkingPeriod(requested, context.availablePeriods)) {
    return { ok: false, code: "OUTSIDE_STAFF_HOURS" };
  }

  const timeOff = context.timeOffPeriods.find((period) =>
    periodsOverlap(requested, period),
  );

  if (timeOff) {
    return { ok: false, code: "TIME_OFF", timeOffReason: timeOff.reason };
  }

  if (!sessionAvailability(context, requested).ok) {
    return { ok: false, code: "CONFLICT" };
  }

  return { ok: false, code: "SLOT_UNAVAILABLE" };
}
