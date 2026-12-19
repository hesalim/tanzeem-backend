import type { PoolConnection, RowDataPacket } from "mysql2/promise";

type BusinessLimitRow = RowDataPacket & {
  id: number;
  max_staff: number;
};

export async function lockBusinessAndCheckStaffCapacity(
  connection: PoolConnection,
  businessId: number,
) {
  const [businessRows] = await connection.query<BusinessLimitRow[]>(
    `
      SELECT id, max_staff
      FROM businesses
      WHERE id = ?
        AND is_active = TRUE
      LIMIT 1
      FOR UPDATE
    `,
    [businessId],
  );

  if (businessRows.length === 0) {
    throw new Error("BUSINESS_NOT_FOUND_OR_INACTIVE");
  }

  const maxStaff = Number(businessRows[0].max_staff);

  const [countRows] = await connection.query<
    (RowDataPacket & { active_staff_count: number })[]
  >(
    `
      SELECT COUNT(*) AS active_staff_count
      FROM staff
      WHERE business_id = ?
        AND is_owner = FALSE
        AND is_active = TRUE
    `,
    [businessId],
  );

  const activeStaff = Number(countRows[0]?.active_staff_count ?? 0);

  return {
    maxStaff,
    activeStaff,
    available: Math.max(0, maxStaff - activeStaff),
    hasCapacity: activeStaff < maxStaff,
  };
}
