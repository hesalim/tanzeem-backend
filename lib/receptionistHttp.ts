import { getAuthUser, requireActiveUser, requireOwner } from "@/lib/auth";
import { mapDomainError } from "@/lib/booking/http";
import { adminErrorResponse, requireAdmin } from "@/lib/adminAuth";
import { parseResourceId, receptionistErrorResponse } from "@/lib/receptionists";

export async function ownerBusiness(request:Request) {
  const auth=getAuthUser(request);
  requireOwner(auth);
  await requireActiveUser(auth);
  if(auth.businessId===null) throw new Error("FORBIDDEN");
  return auth.businessId;
}
export async function adminBusiness(request:Request,value:string) {
  await requireAdmin(request);
  return parseResourceId(value);
}
export function receptionistHTTPError(error:unknown,admin=false) {
  const response=receptionistErrorResponse(error);
  if(response) return response;
  if(admin) return adminErrorResponse(error)??mapDomainError(error,"Receptionist request failed");
  return mapDomainError(error,"Receptionist request failed");
}
