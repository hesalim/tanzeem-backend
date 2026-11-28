import type { FieldPacket, Pool, PoolConnection, RowDataPacket } from "mysql2/promise";

export type SqlExecutor = Pool | PoolConnection;

export async function queryRows<T extends RowDataPacket>(
  executor: SqlExecutor,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const [rows] = (await executor.query(sql, params)) as [T[], FieldPacket[]];
  return rows;
}
