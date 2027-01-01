import type { RowDataPacket } from "mysql2/promise";
import pool from "@/lib/db";
import { getAuthUser, requireActiveUser, requireOwner } from "@/lib/auth";
import { formFromRow, lockBookingForm, normalizeQuestions } from "@/lib/bookingQuestions";
import { mapDomainError } from "@/lib/booking/http";

async function authorize(request: Request) {
  const auth = getAuthUser(request);
  requireOwner(auth);
  await requireActiveUser(auth);
  if (!auth.businessId) throw new Error("FORBIDDEN");
  return auth.businessId;
}

function errorResponse(error: unknown) {
  if (error instanceof Error && error.message === "FORBIDDEN") {
    return Response.json({message:"Owner access required"},{status:403});
  }
  if (error instanceof SyntaxError) return Response.json({message:"Invalid form data"},{status:400});
  return mapDomainError(error,"Could not manage booking questions");
}

export async function GET(request: Request) {
  try {
    const businessId = await authorize(request);
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT booking_questions_enabled, booking_questions_version, booking_questions FROM businesses WHERE id=? AND is_active=TRUE AND (subscription_expires_at IS NULL OR subscription_expires_at>NOW())", [businessId],
    );
    if (!rows.length) return Response.json({message:"Business not available"},{status:404});
    const form = formFromRow(rows[0] as unknown as Parameters<typeof formFromRow>[0]);
    const [services] = await pool.query<RowDataPacket[]>(
      "SELECT id,name,is_active FROM services WHERE business_id=? ORDER BY name,id",[businessId],
    );
    return Response.json({...form,services},{headers:{"Cache-Control":"no-store"}});
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const businessId = await authorize(request);
    const body = await request.json();
    if (!body || typeof body !== "object" || !Number.isSafeInteger(body.version) || body.version < 0) {
      return Response.json({message:"A valid form version is required"},{status:400});
    }
    const db = await pool.getConnection();
    try {
      await db.beginTransaction();
      const form = await lockBookingForm(db,businessId);
      if (!form.enabled) {
        await db.rollback();
        return Response.json({message:"Custom booking questions are not enabled for this business"},{status:403});
      }
      if (form.version !== body.version) {
        await db.rollback();
        return Response.json({message:"The form has changed. Reload before editing again."},{status:409});
      }
      const [services] = await db.query<RowDataPacket[]>("SELECT id FROM services WHERE business_id=?",[businessId]);
      const questions = normalizeQuestions(body.questions,form.questions,new Set(services.map(s=>Number(s.id))));
      await db.execute("UPDATE businesses SET booking_questions=?,booking_questions_version=booking_questions_version+1 WHERE id=?",
        [JSON.stringify(questions),businessId]);
      await db.commit();
      return Response.json({enabled:true,version:form.version+1,questions},{headers:{"Cache-Control":"no-store"}});
    } catch(error) {
      await db.rollback();
      throw error;
    } finally {
      db.release();
    }
  } catch(error) {
    return errorResponse(error);
  }
}
