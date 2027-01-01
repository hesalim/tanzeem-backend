import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import pool from "@/lib/db";

export const MAX_RECEPTIONISTS = 100;
export function parseReceptionistLimit(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
  const amount=Number(value);
  return Number.isSafeInteger(amount) && amount>=0 && amount<=MAX_RECEPTIONISTS ? amount : null;
}
export class ReceptionistError extends Error {
  constructor(message:string, public status:400|403|404|409) {super(message);}
}
function fail(message:string,status:400|403|404|409):never {throw new ReceptionistError(message,status);}
export function receptionistErrorResponse(error:unknown) {
  if (error instanceof ReceptionistError) return Response.json({message:error.message},{status:error.status});
  if (error instanceof SyntaxError) return Response.json({message:"Invalid request"},{status:400});
  return null;
}

export async function countActiveReceptionists(db: PoolConnection,businessId:number) {
  const [rows]=await db.query<RowDataPacket[]>("SELECT COUNT(*) AS active_receptionists FROM users WHERE business_id=? AND role='RECEPTIONIST' AND is_active=TRUE",[businessId]);
  return Number(rows[0].active_receptionists);
}
async function lockBusiness(db: PoolConnection,businessId:number) {
  const [rows]=await db.query<RowDataPacket[]>("SELECT id,max_receptionists FROM businesses WHERE id=? FOR UPDATE",[businessId]);
  if(!rows.length) fail("Business not found",404);
  return Number(rows[0].max_receptionists);
}
function parseAccount(body:unknown) {
  if(!body||typeof body!=="object"||Array.isArray(body)) fail("Invalid receptionist details",400);
  const data=body as Record<string,unknown>;
  const firstName=typeof data.firstName==="string"?data.firstName.trim():"";
  const lastName=typeof data.lastName==="string"?data.lastName.trim():"";
  const email=typeof data.email==="string"?data.email.trim().toLowerCase():"";
  const phone=typeof data.phone==="string"?data.phone.trim():"";
  if(!firstName||firstName.length>100||lastName.length>100||email.length>150||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||phone.length>30) fail("Enter a valid name, email and phone (optional)",400);
  return {firstName,lastName:lastName||null,email,phone:phone||null};
}
const noStore={"Cache-Control":"no-store"};
export async function listReceptionists(businessId:number) {
  const [business]=await pool.query<RowDataPacket[]>("SELECT max_receptionists FROM businesses WHERE id=?",[businessId]);
  if(!business.length) fail("Business not found",404);
  const [accounts]=await pool.query<RowDataPacket[]>(
    "SELECT id,first_name,last_name,email,phone,is_active,created_at FROM users WHERE business_id=? AND role='RECEPTIONIST' ORDER BY is_active DESC,first_name,id",[businessId],
  );
  const limit=Number(business[0].max_receptionists);
  const active=accounts.filter(a=>Boolean(Number(a.is_active))).length;
  return Response.json({limit,active,remaining:Math.max(0,limit-active),accounts},{headers:noStore});
}
async function enforceCapacity(db:PoolConnection,businessId:number,limit:number) {
  const active=await countActiveReceptionists(db,businessId);
  if(active>=limit) fail(`Receptionist allowance reached (${active}/${limit}). Contact Tanzeem to increase it.`,409);
}

export async function createReceptionist(businessId:number,body:unknown) {
  const item=parseAccount(body);
  const password=randomBytes(18).toString("base64url");
  const passwordHash=await bcrypt.hash(password,12);
  const db=await pool.getConnection();
  try {
    await db.beginTransaction();
    const limit=await lockBusiness(db,businessId);
    await enforceCapacity(db,businessId,limit);
    const [result]=await db.execute<ResultSetHeader>(
      "INSERT INTO users (business_id,first_name,last_name,email,phone,password_hash,role,is_active) VALUES (?,?,?,?,?,?,'RECEPTIONIST',TRUE)",
      [businessId,item.firstName,item.lastName,item.email,item.phone,passwordHash],
    );
    await db.commit();
    // Password is returned once over an authenticated response. Never stored as plaintext.
    return Response.json({message:"Receptionist created",userId:Number(result.insertId),email:item.email,temporaryPassword:password},{status:201,headers:noStore});
  } catch(error) {
    try {await db.rollback();} catch {}
    if((error as {code?:string})?.code==="ER_DUP_ENTRY") fail("This email is already used by an account",409);
    throw error;
  } finally {db.release();}
}

export async function changeReceptionist(businessId:number,userId:number,action:unknown) {
  if (typeof action!=="string" || !["ACTIVATE","DEACTIVATE","RESET_PASSWORD"].includes(action)) fail("Invalid receptionist action",400);
  const password=action==="RESET_PASSWORD"?randomBytes(18).toString("base64url"):null;
  const passwordHash=password?await bcrypt.hash(password,12):null;
  const db=await pool.getConnection();
  try {
    await db.beginTransaction();
    const limit=await lockBusiness(db,businessId);
    const [rows]=await db.query<RowDataPacket[]>(
      "SELECT id,email,is_active FROM users WHERE id=? AND business_id=? AND role='RECEPTIONIST' FOR UPDATE",[userId,businessId],
    );
    if(!rows.length) fail("Receptionist not found",404);
    const active=Boolean(Number(rows[0].is_active));
    const scope=[userId,businessId];
    if(action==="ACTIVATE"&&!active) {
      await enforceCapacity(db,businessId,limit);
      await db.execute("UPDATE users SET is_active=TRUE,updated_at=NOW() WHERE id=? AND business_id=? AND role='RECEPTIONIST'",scope);
    } else if(action==="DEACTIVATE"&&active) {
      // Reactivation does not revalidate earlier sessions.
      await db.execute("UPDATE users SET is_active=FALSE,token_version=token_version+1,updated_at=NOW() WHERE id=? AND business_id=? AND role='RECEPTIONIST'",scope);
    } else if(action==="RESET_PASSWORD") {
      if(!active) fail("Reactivate the account before resetting its password",409);
      await db.execute("UPDATE users SET password_hash=?,token_version=token_version+1,updated_at=NOW() WHERE id=? AND business_id=? AND role='RECEPTIONIST'",[passwordHash,...scope]);
    }
    await db.commit();
    return Response.json({message:"Receptionist updated",...(password?{email:rows[0].email,temporaryPassword:password}:{})},{headers:noStore});
  } catch(error) {
    try {await db.rollback();} catch {}
    throw error;
  } finally {db.release();}
}
export function parseResourceId(value:string) {
  const id=Number(value);
  if(!/^\d+$/.test(value)||!Number.isSafeInteger(id)||id<=0) fail("Invalid resource ID",400);
  return id;
}
