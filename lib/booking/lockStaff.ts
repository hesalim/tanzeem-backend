import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { BookingError } from "@/lib/booking/errors";

type StaffRow = RowDataPacket & {
  id: number;
};

export async function lockStaffForUpdate(
  connection: PoolConnection,
  businessId: number,
  staffId: number,
) {
  const [rows] = await connection.query<StaffRow[]>(
    `
      SELECT id
      FROM staff
      WHERE id = ?
        AND business_id = ?
        AND is_active = TRUE
      LIMIT 1
      FOR UPDATE
    `,
    [staffId, businessId],
  );

  if (rows.length === 0) {
    throw new BookingError("STAFF_NOT_FOUND", "Team member not found", 404);
  }
}

export async function lockAppointmentForUpdate(
  connection: PoolConnection,
  businessId: number,
  appointmentId: number,
) {
  const [rows] = await connection.query<
    (RowDataPacket & {
      id: number;
      staff_id: number;
      status: string;
      start_at: string;
      customer_id: number;
    })[]
  >(
    `
      SELECT
        id,
        staff_id,
        customer_id,
        start_at,
        status
      FROM appointments
      WHERE id = ?
        AND business_id = ?
      LIMIT 1
      FOR UPDATE
    `,
    [appointmentId, businessId],
  );

  if (rows.length === 0) {
    throw new BookingError(
      "APPOINTMENT_NOT_FOUND",
      "Appointment not found",
      404,
    );
  }

  return rows[0];
}

export async function assertCustomerInBusiness(
  connection: PoolConnection,
  businessId: number,
  customerId: number,
) {
  const [rows] = await connection.query<RowDataPacket[]>(
    `
      SELECT id
      FROM customers
      WHERE id = ?
        AND business_id = ?
        AND is_active = TRUE
      LIMIT 1
    `,
    [customerId, businessId],
  );

  if (rows.length === 0) {
    throw new BookingError("CUSTOMER_NOT_FOUND", "Customer not found", 404);
  }
}
