import pool from "@/lib/db";
import {
  generateAvailableSlots,
  loadScheduleContext,
  SLOT_INTERVAL_MINUTES,
  type SlotUnavailabilityReason,
  type PublicSessionRequest,
} from "@/lib/scheduling/schedule";

export { SLOT_INTERVAL_MINUTES };
export type { SlotUnavailabilityReason };

export type AvailableSlot = {
  startTime: string;
  endTime: string;
  startAt: string;
  endAt: string;
};

export type GetAvailableSlotsInput = {
  businessId: number;
  staffId: number;
  date: string;
  durationMinutes: number;
  excludeAppointmentId?: number | null;
  publicSession?: PublicSessionRequest;
};

export type GetAvailableSlotsResult = {
  date: string;
  staffId: number;
  durationMinutes: number;
  intervalMinutes: number;
  slots: AvailableSlot[];
  reason?: SlotUnavailabilityReason;
};

export async function getAvailableSlots(
  input: GetAvailableSlotsInput,
): Promise<GetAvailableSlotsResult> {
  const { businessId, staffId, date, durationMinutes } = input;

  const context = await loadScheduleContext(pool, {
    businessId,
    staffId,
    date,
    excludeAppointmentId: input.excludeAppointmentId,
    publicSession: input.publicSession,
  });

  if (context.reason) {
    return {
      date,
      staffId,
      durationMinutes,
      intervalMinutes: SLOT_INTERVAL_MINUTES,
      slots: [],
      reason: context.reason,
    };
  }

  return {
    date,
    staffId,
    durationMinutes,
    intervalMinutes: SLOT_INTERVAL_MINUTES,
    slots: generateAvailableSlots(context, durationMinutes),
  };
}
