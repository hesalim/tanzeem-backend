import { ownerBusiness, receptionistHTTPError } from "@/lib/receptionistHttp";
import { createReceptionist, listReceptionists } from "@/lib/receptionists";
export async function GET(request:Request) {
  try {return await listReceptionists(await ownerBusiness(request));}
  catch(error){return receptionistHTTPError(error);}
}
export async function POST(request:Request) {
  try {return await createReceptionist(await ownerBusiness(request),await request.json());}
  catch(error){return receptionistHTTPError(error);}
}
