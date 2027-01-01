import { ownerBusiness, receptionistHTTPError } from "@/lib/receptionistHttp";
import { changeReceptionist, parseResourceId } from "@/lib/receptionists";
export async function PATCH(request:Request,{params}:{params:Promise<{id:string}>}) {
  try {
    const businessId=await ownerBusiness(request);
    const {id}=await params;
    const body=await request.json();
    return await changeReceptionist(businessId,parseResourceId(id),body?.action);
  } catch(error){return receptionistHTTPError(error);}
}
