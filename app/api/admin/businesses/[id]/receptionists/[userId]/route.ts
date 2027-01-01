import { adminBusiness, receptionistHTTPError } from "@/lib/receptionistHttp";
import { changeReceptionist,parseResourceId } from "@/lib/receptionists";
export async function PATCH(request:Request,{params}:{params:Promise<{id:string,userId:string}>}) {
  try {
    const {id,userId}=await params;
    const businessId=await adminBusiness(request,id);
    const body=await request.json();
    return await changeReceptionist(businessId,parseResourceId(userId),body?.action);
  } catch(error){return receptionistHTTPError(error,true);}
}
