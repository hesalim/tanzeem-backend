import type { PoolConnection, ResultSetHeader } from "mysql2/promise";
import { BookingError } from "@/lib/booking/errors";
import {
  assertCustomerInBusiness,
  lockStaffForUpdate,
} from "@/lib/booking/lockStaff";
import { insertWhatsAppConfirmation, insertWhatsAppReminder } from "@/lib/booking/reminders";
import {
  validateIndividualBooking,
  type ValidatedIndividualBooking,
} from "@/lib/booking/validateIndividualBooking";

export type CreateIndividualBookingInput = {
  businessId: number;
  staffId: number;
  serviceIds: number[];
  startAt: string;
  notes: string | null;
  createdByUserId: number | null;
  participantCount?: number;
  customerId?: number;
  resolveCustomer?: (connection: PoolConnection) => Promise<number>;
};

export type CreateIndividualBookingResult = {
  appointmentId: number;
  staffId: number;
  customerId: number;
  startAt: string;
  endAt: string;
  services: ValidatedIndividualBooking["services"];
};

async function insertAppointmentServices(
  connection: PoolConnection,
  appointmentId: number,
  services: ValidatedIndividualBooking["services"],
) {
  for (const service of services) {
    await connection.execute(
      `
        INSERT INTO appointment_services (
          appointment_id,
          service_id,
          price,
          duration_minutes
        )
        VALUES (?, ?, ?, ?)
      `,
      [
        appointmentId,
        service.serviceId,
        service.price,
        service.durationMinutes,
      ],
    );
  }
}

export async function createIndividualBooking(
  connection: PoolConnection,
  input: CreateIndividualBookingInput,
): Promise<CreateIndividualBookingResult> {
  await lockStaffForUpdate(connection, input.businessId, input.staffId);

  const validated = await validateIndividualBooking(connection, {
    businessId: input.businessId,
    staffId: input.staffId,
    serviceIds: input.serviceIds,
    startAt: input.startAt,
    participantCount: input.participantCount ?? 1,
  });

  const customerId = input.resolveCustomer
    ? await input.resolveCustomer(connection)
    : input.customerId;

  if (customerId == null) {
    throw new BookingError("CUSTOMER_NOT_FOUND", "Customer not found", 404);
  }

  await assertCustomerInBusiness(connection, input.businessId, customerId);

  const [appointmentResult] = await connection.execute<ResultSetHeader>(
    `
     INSERT INTO appointments (
  business_id,
  customer_id,
  staff_id,
  start_at,
  end_at,
  status,
  total_price,
  participant_count,
  session_type,
  max_participants,
  notes,
  created_by_user_id
)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      validated.businessId,
      customerId,
      validated.staffId,
      validated.startAt,
      validated.endAt,
      "CONFIRMED",
      validated.totalPrice,
      input.participantCount ?? 1,
      validated.sessionType,
      validated.maxParticipants,
      input.notes,
      input.createdByUserId,
    ],
  );

  const appointmentId = Number(appointmentResult.insertId);

  await insertAppointmentServices(
    connection,
    appointmentId,
    validated.services,
  );

  await insertWhatsAppReminder(connection, {
    appointmentId,
    businessId: validated.businessId,
    date: validated.date,
    startMinutes: validated.startMinutes,
  });

  await insertWhatsAppConfirmation(connection, { appointmentId, businessId: validated.businessId });

  return {
    appointmentId,
    staffId: validated.staffId,
    customerId,
    startAt: validated.startAt,
    endAt: validated.endAt,
    services: validated.services,
  };
}

export { insertAppointmentServices };

