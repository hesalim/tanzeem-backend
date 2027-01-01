import { adminBusiness, receptionistHTTPError } from "@/lib/receptionistHttp";
import { createReceptionist, listReceptionists } from "@/lib/receptionists";
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}) {
  try {return await listReceptionists(await adminBusiness(request,(await params).id));}
  catch(error){return receptionistHTTPError(error,true);}
}
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}) {
  try {return await createReceptionist(await adminBusiness(request,(await params).id),await request.json());}
  catch(error){return receptionistHTTPError(error,true);}
}
