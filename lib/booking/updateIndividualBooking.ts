import type { PoolConnection } from "mysql2/promise";
import { BookingError } from "@/lib/booking/errors";
import {
  assertCustomerInBusiness,
  lockAppointmentForUpdate,
  lockStaffForUpdate,
} from "@/lib/booking/lockStaff";
import { rescheduleWhatsAppReminder } from "@/lib/booking/reminders";
import { insertAppointmentServices } from "@/lib/booking/createIndividualBooking";
import { validateIndividualBooking } from "@/lib/booking/validateIndividualBooking";

export type UpdateIndividualBookingInput = {
  appointmentId: number;
  businessId: number;
  staffId: number;
  customerId: number;
  serviceIds: number[];
  startAt: string;
  participantCount?: number;
  notes: string | null;
};

export async function updateIndividualBooking(
  connection: PoolConnection,
  input: UpdateIndividualBookingInput,
) {
  const previous = await lockAppointmentForUpdate(
    connection,
    input.businessId,
    input.appointmentId,
  );

  await lockStaffForUpdate(connection, input.businessId, input.staffId);

  await assertCustomerInBusiness(
    connection,
    input.businessId,
    input.customerId,
  );

  const validated = await validateIndividualBooking(connection, {
    businessId: input.businessId,
    staffId: input.staffId,
    serviceIds: input.serviceIds,
    startAt: input.startAt,
    participantCount: input.participantCount ?? 1,
    excludeAppointmentId: input.appointmentId,
  });

  const [updateResult] = await connection.execute(
    `
      UPDATE appointments
SET
  customer_id = ?,
  staff_id = ?,
  start_at = ?,
  end_at = ?,
  total_price = ?,
  participant_count = ?,
  session_type = ?,
  max_participants = ?,
  notes = ?
WHERE id = ?
  AND business_id = ?
    `,
    [
      input.customerId,
      validated.staffId,
      validated.startAt,
      validated.endAt,
      validated.totalPrice,
      input.participantCount ?? 1,
      validated.sessionType,
      validated.maxParticipants,
      input.notes,
      input.appointmentId,
      input.businessId,
    ],
  );

  const affectedRows = Number(
    (updateResult as { affectedRows?: number }).affectedRows ?? 0,
  );

  if (affectedRows === 0) {
    throw new BookingError(
      "APPOINTMENT_NOT_FOUND",
      "Appointment not found",
      404,
    );
  }

  if (Number(previous.customer_id) !== input.customerId) {
    await connection.execute("UPDATE appointments SET booking_answers=NULL WHERE id=? AND business_id=?", [input.appointmentId,input.businessId]);
  }

  await connection.execute(
    `
      DELETE FROM appointment_services
      WHERE appointment_id = ?
    `,
    [input.appointmentId],
  );

  await insertAppointmentServices(
    connection,
    input.appointmentId,
    validated.services,
  );

  if (
    previous.status === "CONFIRMED" &&
    (previous.start_at !== validated.startAt ||
      Number(previous.customer_id) !== input.customerId)
  ) {
    await rescheduleWhatsAppReminder(connection, {
      businessId: input.businessId,
      appointmentId: input.appointmentId,
      date: validated.date,
      startMinutes: validated.startMinutes,
    });
  }
  return {
    staffId: validated.staffId,
  };
}

