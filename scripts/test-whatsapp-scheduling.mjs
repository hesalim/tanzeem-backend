import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import db from "../lib/db.ts";
import { insertWhatsAppReminder, insertWhatsAppConfirmation, rescheduleWhatsAppReminder } from "../lib/booking/reminders.ts";
import { PATCH } from "../app/api/appointments/[id]/route.ts";

const pool=db.default??db;
afterEach(()=>mock.restoreAll());
test("booking queues a separate immediate confirmation without changing existing jobs; reminder is a separate day-before job",async()=>{
  const calls=[];
  const txn={execute:async(sql,p)=>{calls.push([sql,p]);return [{affectedRows:1}];}};
  await insertWhatsAppReminder(txn,{appointmentId:20,businessId:4,date:"2099-01-04",startMinutes:600});
  await insertWhatsAppConfirmation(txn,{appointmentId:20,businessId:4});
  assert.equal(calls.length,2);
  assert.match(calls[0][0],/DATE_SUB\(CAST\(\? AS DATETIME\),INTERVAL 1 DAY\)/);
  assert.match(calls[0][0],/b.whatsapp_reminders_enabled=TRUE/);
  assert.match(calls[0][0],/b.whatsapp_reminders_version/);
  assert.match(calls[0][0],/ON DUPLICATE KEY UPDATE id=appointment_reminders.id/);
  assert.deepEqual(calls[0][1],[20,"2099-01-04 10:00:00",4,"2099-01-04 10:00:00"]);
  assert.match(calls[1][0],/'WHATSAPP','CONFIRMATION',b.whatsapp_confirmations_version,NOW\(\)/);
  assert.match(calls[1][0],/DATE_ADD\(NOW\(\),INTERVAL 60 MINUTE\)/);
  assert.match(calls[1][0],/a.id=\? AND a.business_id=\? AND a.status='CONFIRMED' AND a.start_at>NOW\(\)/);
  assert.match(calls[1][0],/b.whatsapp_confirmations_enabled=TRUE/);
  assert.match(calls[1][0],/ON DUPLICATE KEY UPDATE id=appointment_reminders.id/);
  assert.deepEqual(calls[1][1],[20,4]);
});
test("rescheduling never modifies the confirmation row or revives a disabled reminder",async()=>{
  const txn={
    query:async(sql,p)=>{assert.match(sql,/message_type='REMINDER' FOR UPDATE/);assert.deepEqual(p,[20,4]);return [[{id:5}]];},
    execute:async(sql,p)=>{
      assert.match(sql,/r.message_type='REMINDER'/);
      assert.match(sql,/r.status=IF\(b.whatsapp_reminders_enabled=TRUE/);
      assert.match(sql,/r.feature_version=b.whatsapp_reminders_version/);
      assert.doesNotMatch(sql,/CONFIRMATION/);
      assert.deepEqual(p,["2099-01-04 10:00:00","2099-01-04 10:00:00",20,4]);
    },
  };
  await rescheduleWhatsAppReminder(txn,{appointmentId:20,businessId:4,date:"2099-01-04",startMinutes:600});
});
test("only pending-to-confirmed transitions queue both jobs; cancellation and completion cancel pending jobs of both types",async()=>{
  const secret=randomUUID();
  process.env.JWT_SECRET=secret;
  const jwtToken=jwt.sign({userId:1,businessId:4,role:"OWNER",staffId:null},secret);
  let previous="PENDING_DEPOSIT",writes=[];
  mock.method(pool,"query",async sql=>{
    if(sql.includes("FROM users"))return [[{id:1,role:"OWNER",business_id:4,token_version:0}]];
    if(sql.includes("FROM businesses"))return [[{id:4}]];
    throw Error(sql);
  });
  mock.method(pool,"getConnection",async()=>({
    beginTransaction:async()=>{},rollback:async()=>{},commit:async()=>{},release:()=>{},
    query:async(sql,p)=>{
      if(sql.includes("FROM appointments")){assert.deepEqual(p,["20",4]);return [[{id:20,staff_id:3,status:previous,reservation_expired:0}]];}
      if(sql.includes("FROM staff"))return [[{id:3}]];
      throw Error(sql);
    },
    execute:async(sql,p)=>{writes.push([sql,p]);if(sql.includes("UPDATE appointments"))previous=p[0];return [{affectedRows:1}];}
  }));
  const patch=async status=>PATCH(new Request("https://example.invalid/api/appointments/20",{method:"PATCH",headers:{authorization:"Bearer "+jwtToken,"content-type":"application/json"},body:JSON.stringify({status})}),{params:Promise.resolve({id:"20"})});
  assert.equal((await patch("CONFIRMED")).status,200);
  assert.equal(writes.filter(([sql])=>sql.includes("INSERT INTO appointment_reminders")).length,2);
  assert.match(writes[1][0],/'REMINDER'/);
  assert.match(writes[2][0],/'CONFIRMATION'/);
  writes=[];
  assert.equal((await patch("CONFIRMED")).status,200);
  assert.equal(writes.filter(([sql])=>sql.includes("INSERT INTO appointment_reminders")).length,0);
  for(const status of ["COMPLETED","CANCELLED"]){
    writes=[];
    assert.equal((await patch(status)).status,200);
    const [sql,p]=writes.find(([sql])=>sql.includes("UPDATE appointment_reminders"));
    assert.match(sql,/status IN \('PENDING', 'FAILED'\)/);
    assert.doesNotMatch(sql,/message_type/);
    assert.deepEqual(p,["20",4]);
  }
});
