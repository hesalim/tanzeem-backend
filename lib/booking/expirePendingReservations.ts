import type { ResultSetHeader } from "mysql2/promise";
import pool from "@/lib/db";

export async function expirePendingReservations(
  businessId: number,
): Promise<number> {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    // 1. Expire appointments whose reservation deadline has passed.
    const [appointmentResult] = await connection.execute<ResultSetHeader>(
      `
          UPDATE appointments
          SET status = 'EXPIRED'
          WHERE status = 'PENDING_DEPOSIT'
            AND reservation_expires_at IS NOT NULL
            AND reservation_expires_at <= NOW()
           AND business_id = ?
`,
      [businessId],
    );

    // 2. Expire pending and submitted payments belonging
    //    to expired appointments.
    await connection.execute<ResultSetHeader>(
      `
        UPDATE payments p
        INNER JOIN appointments a
          ON a.id = p.appointment_id
          AND a.business_id = p.business_id
        SET p.status = 'EXPIRED'
        WHERE a.status = 'EXPIRED'
          AND a.reservation_expires_at <= NOW()
          AND p.status IN ('PENDING', 'SUBMITTED')
        AND p.business_id = ?
`,
      [businessId],
    );

    // 3. Expire outstanding submissions.
    await connection.execute<ResultSetHeader>(
      `
        UPDATE payment_submissions ps
        INNER JOIN payments p
          ON p.id = ps.payment_id
        SET ps.status = 'EXPIRED'
        WHERE p.status = 'EXPIRED'
          AND ps.status = 'PENDING'
        AND p.business_id = ?
`,
      [businessId],
    );

    await connection.commit();

    return appointmentResult.affectedRows;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {}

    throw error;
  } finally {
    connection.release();
  }
}
