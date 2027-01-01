import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareConfirmationTemplate } from "./prepare-whatsapp-confirmation-template.mjs";
import { WHATSAPP_CONFIRMATION_BODY, WHATSAPP_CONFIRMATION_TEMPLATE } from "../lib/whatsappTemplates.ts";
const env={
  WHATSAPP_BUSINESS_ACCOUNT_ID:"123",
  WHATSAPP_ACCESS_TOKEN:"synthetic-not-real",
  WHATSAPP_API_VERSION:"v27.0",
  WHATSAPP_TEMPLATE_LANGUAGE:"en",
};
const exact={name:WHATSAPP_CONFIRMATION_TEMPLATE,language:"en",category:"UTILITY",status:"APPROVED",components:[{type:"BODY",text:WHATSAPP_CONFIRMATION_BODY}]};

test("template command is read-only by default, submits only missing exact locale on explicit flag",async()=>{
  for(const submit of [false,true]){
    const requests=[];
    const request=async(url,opts)=>{
      requests.push([url,opts]);
      if(opts.method==="POST"){
        assert.ok(submit);
        const data=JSON.parse(opts.body);
        assert.deepEqual([data.name,data.language,data.category],["appointment_confirmation","en","UTILITY"]);
        assert.equal(data.components[0].text,WHATSAPP_CONFIRMATION_BODY);
        assert.equal(data.components[0].example.body_text[0].length,5);
        return Response.json({id:"45",status:"PENDING",category:"UTILITY"});
      }
      assert.ok(url.includes("name=appointment_confirmation"));
      return Response.json({data:[]});
    };
    await prepareConfirmationTemplate({args:submit?["--submit"]:[],env,request,log:()=>{}});
    assert.equal(requests.length,submit?2:1);
    assert.ok(requests.every(([url,opts])=>url.startsWith("https://graph.facebook.com/v27.0/123/message_templates")&&!url.includes(env.WHATSAPP_ACCESS_TOKEN)&&opts.headers.Authorization==="Bearer "+env.WHATSAPP_ACCESS_TOKEN));
  }
});
test("existing matching template is never re-submitted; conflicting body or extra pages block creation",async()=>{
  let calls=0; const request=result=>async(_url,opts)=>{calls++;assert.notEqual(opts.method,"POST");return Response.json(result);};
  await prepareConfirmationTemplate({args:["--submit"],env,request:request({data:[exact]}),log:()=>{}});
  await assert.rejects(prepareConfirmationTemplate({args:["--submit"],env,request:request({data:[{...exact,components:[{type:"BODY",text:"other"}]}]}),log:()=>{}}),/different template/);
  await assert.rejects(prepareConfirmationTemplate({args:["--submit"],env,request:request({data:[],paging:{next:"next"}}),log:()=>{}}),/More results/);
  assert.equal(calls,3);
});
test("invalid settings or flags stop before making a request",async()=>{
  const request=async()=>{throw Error("Unexpected request");};
  await assert.rejects(prepareConfirmationTemplate({args:["--send"],env,request}),/Usage/);
  await assert.rejects(prepareConfirmationTemplate({env:{...env,WHATSAPP_BUSINESS_ACCOUNT_ID:"not-id"},request}),/Check WABA/);
});
