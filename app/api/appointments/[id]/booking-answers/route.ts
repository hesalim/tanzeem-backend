import type { RowDataPacket } from "mysql2/promise";
import { getAuthUser, requireActiveUser } from "@/lib/auth";
import pool from "@/lib/db";
import { jsonArray, type BookingAnswer } from "@/lib/bookingQuestions";
import { mapDomainError } from "@/lib/booking/http";

export async function GET(request: Request,{params}:{params:Promise<{id:string}>}) {
  try {
    const auth = getAuthUser(request);
    await requireActiveUser(auth);
    if (!auth.businessId || !["OWNER","STAFF","RECEPTIONIST"].includes(auth.role) || (auth.role==="STAFF" && !auth.staffId)) {
      return Response.json({message:"Access denied"},{status:403});
    }
    const {id} = await params;
    const appointmentId = Number(id);
    if (!Number.isSafeInteger(appointmentId) || appointmentId<=0) return Response.json({message:"Appointment not found"},{status:404});
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT booking_answers FROM appointments WHERE id=? AND business_id=?"+(auth.role==="STAFF"?" AND staff_id=?":"")+" LIMIT 1",
      auth.role==="STAFF"?[appointmentId,auth.businessId,auth.staffId]:[appointmentId,auth.businessId],
    );
    if (!rows.length) return Response.json({message:"Appointment not found"},{status:404});
    return Response.json({answers:jsonArray<BookingAnswer>(rows[0].booking_answers)},{headers:{"Cache-Control":"no-store"}});
  } catch(error) {
    return mapDomainError(error,"Could not load booking answers");
  }
}
