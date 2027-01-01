// Read-only unless --submit is explicitly provided. Never sends a WhatsApp message.
// Run with npx tsx --env-file=.env.local scripts/prepare-whatsapp-confirmation-template.mjs [--submit]
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  WHATSAPP_CONFIRMATION_TEMPLATE as name,
  WHATSAPP_CONFIRMATION_BODY as body,
  WHATSAPP_CONFIRMATION_SAMPLES as samples,
} from "../lib/whatsappTemplates.ts";

export async function prepareConfirmationTemplate({ args = [], env = process.env, request = fetch, log = console.log } = {}) {
  if(args.some(arg=>arg!=="--submit")) throw Error("Usage: provide no arguments to check, or --submit to create.");
  const submit=args.includes("--submit");
  const waba=env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  const token=env.WHATSAPP_ACCESS_TOKEN;
  const version=env.WHATSAPP_API_VERSION;
  const language=env.WHATSAPP_CONFIRMATION_TEMPLATE_LANGUAGE ?? env.WHATSAPP_TEMPLATE_LANGUAGE ?? "en";
  if(!waba||!/^\d+$/.test(waba)||!token?.trim()||!version||!/^v\d+\.\d+$/.test(version)||!/^en(_[A-Z]{2})?$/.test(language)){
    throw Error("Check WABA ID, server access token, API version and English template language in your local environment.");
  }
  const endpoint="https://graph.facebook.com/"+version+"/"+waba+"/message_templates";
  const headers={Authorization:"Bearer "+token,"Content-Type":"application/json"};
  async function call(url, options={}) {
    const r=await request(url,{headers,redirect:"error",signal:AbortSignal.timeout(15000),...options});
    const result=await r.json();
    if(!r.ok || result.error) throw Error("Meta request failed (HTTP "+r.status+", code "+(Number(result.error?.code)||"unknown")+"). Check template management permission and Meta dashboard.");
    return result;
  }
  const query=new URLSearchParams({name,fields:"id,name,language,status,category,components",limit:"100"});
  const result=await call(endpoint+"?"+query.toString());
  if(!Array.isArray(result.data)) throw Error("Unexpected template response. No changes made.");
  const existing=result.data.filter(t=>t.name===name&&t.language===language);
  if(existing.length>1) throw Error("Multiple templates match; inspect the Meta dashboard before proceeding.");
  if(existing.length===1) {
    const current=existing[0];
    // The optional static Tanzeem footer needs no send-time parameters.
    // Never accept additional dynamic components or change an existing template.
    const components=current.components;
    const matchingBody=Array.isArray(components)&&components[0]?.type==="BODY"&&components[0].text===body;
    const matchingFooter=Array.isArray(components)&&(components.length===1||
      (components.length===2&&components[1]?.type==="FOOTER"&&components[1].text==="Powered by Tanzeem"));
    if(current.category!=="UTILITY"||!matchingBody||!matchingFooter) {
      throw Error("A different template already exists with this name/language. Review it manually; no changes made.");
    }
    log(JSON.stringify({name,language,category:current.category,status:current.status},null,2));
    log(current.status==="APPROVED"?"Verified the matching approved template. Keep global sending off until staging tests pass.":"Template exists. Wait for Meta approval and check again.");
    return;
  }
  if(result.paging?.next) throw Error("More results exist. Inspect the dashboard before creating a template.");
  const payload={name,language,category:"UTILITY",components:[{type:"BODY",text:body,example:{body_text:[samples]}}]};
  if(!submit){
    log("Template does not exist for this language. Proposed registration:");
    log(JSON.stringify(payload,null,2));
    log("Re-run with --submit to submit it to Meta. No template or message has been created.");
    return;
  }
  const created=await call(endpoint,{method:"POST",body:JSON.stringify(payload)});
  log(JSON.stringify({name,language,id:created.id,status:created.status,category:created.category},null,2));
  log("Check Meta approval before enabling confirmations. No messages were sent.");
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
prepareConfirmationTemplate({args:process.argv.slice(2)}).catch(error=>{
  // Never dump request headers, raw provider response or environment.
  console.error(error instanceof Error?error.message:"Template request failed");
  process.exitCode=1;
});
}
