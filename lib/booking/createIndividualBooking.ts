import type { PoolConnection, ResultSetHeader } from "mysql2/promise";
import { BookingError } from "@/lib/booking/errors";
import {
  assertCustomerInBusiness,
  lockStaffForUpdate,
} from "@/lib/booking/lockStaff";
import { insertWhatsAppReminder } from "@/lib/booking/reminders";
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
  requireDeposit?: boolean;
  resolveCustomer?: (connection: PoolConnection) => Promise<number>;
};

export type CreateIndividualBookingResult = {
  appointmentId: number;
  staffId: number;
  customerId: number;
  startAt: string;
  endAt: string;
  totalPrice: number;
  totalDeposit: number;
  status: "PENDING_DEPOSIT" | "CONFIRMED";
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
          duration_minutes,
          requires_deposit,
          deposit_amount
        )
        VALUES (?, ?, ?, ?, ?, ?)
      `,
      [
        appointmentId,
        service.serviceId,
        service.price,
        service.durationMinutes,
        service.requiresDeposit,
        service.requiresDeposit ? service.depositAmount : 0,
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

  const requiresDeposit =
    input.requireDeposit === true && validated.totalDeposit > 0;

  const appointmentStatus = requiresDeposit ? "PENDING_DEPOSIT" : "CONFIRMED";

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
      notes,
      created_by_user_id,
      deposit_required,
      reservation_expires_at
    )
    VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      IF(?, DATE_ADD(NOW(), INTERVAL 24 HOUR), NULL)
    )
  `,
    [
      validated.businessId,
      customerId,
      validated.staffId,
      validated.startAt,
      validated.endAt,
      appointmentStatus,
      validated.totalPrice,
      input.participantCount ?? 1,
      input.notes,
      input.createdByUserId,
      validated.totalDeposit,
      requiresDeposit,
    ],
  );

  const appointmentId = Number(appointmentResult.insertId);

  await insertAppointmentServices(
    connection,
    appointmentId,
    validated.services,
  );

  if (appointmentStatus === "CONFIRMED") {
    await insertWhatsAppReminder(connection, {
      appointmentId,
      businessId: validated.businessId,
      date: validated.date,
      startMinutes: validated.startMinutes,
    });
  }
  return {
    appointmentId,
    staffId: validated.staffId,
    customerId,
    startAt: validated.startAt,
    endAt: validated.endAt,
    totalPrice: validated.totalPrice,
    totalDeposit: validated.totalDeposit,
    status: appointmentStatus,
    services: validated.services,
  };
}

export { insertAppointmentServices };
