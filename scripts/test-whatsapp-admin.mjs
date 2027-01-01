import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import db from "../lib/db.ts";
import { POST } from "../app/api/admin/businesses/route.ts";
import { PATCH } from "../app/api/admin/businesses/[id]/route.ts";

const pool = db.default ?? db;
const secret = randomUUID();
process.env.JWT_SECRET = secret;
process.env.TANZEEM_ADMIN_EMAIL = "admin@example.invalid";
const token = jwt.sign({ userId: 1, role: "SUPER_ADMIN" }, secret);
const request = (method, body, authorized = true) => new Request("https://example.invalid", {
  method, headers: {"Content-Type":"application/json", ...(authorized ? {cookie:"tanzeem_admin_session="+token} : {})},
  body: JSON.stringify(body),
});
const patch = (body, authorized = true) => PATCH(request("PATCH",body,authorized), {params:Promise.resolve({id:"5"})});
const create = (body, authorized = true) => POST(request("POST", {
  name:"Studio", businessType:"Salon", ownerFirstName:"Sam", ownerEmail:"owner@example.invalid",
  initialPassword:"synthetic-password", expiresAt:"2099-01-01", ...body
}, authorized));

afterEach(() => mock.restoreAll());
function fixture() {
  let limit = 100, topup = 0;
  const changes = [], writes = [];
  mock.method(pool,"query",async () => [[{id:1,email:"admin@example.invalid"}]]);
  mock.method(pool,"getConnection",async () => ({
    beginTransaction: async () => {}, rollback: async () => {}, commit: async () => {}, release: () => {},
    query: async (sql, params) => {
      if (sql.includes("SELECT id FROM users")) return [[]];
      if (sql.includes("whatsapp_monthly_limit FROM businesses")) return [[{id:5,whatsapp_monthly_limit:limit}]];
      if (sql.includes("topup_request_id=?")) return [changes.filter(c => c[5] === params[0]).map(c => ({business_id:c[0],amount:c[4]}))];
      if (sql.includes("DATE_FORMAT(UTC_DATE()")) return [[{month_start:"2027-01-01"}]];
      if (sql.includes("AS active_receptionists")) return [[{active_receptionists:2}]];
      if (sql.includes("SELECT topup_messages")) return [[{topup_messages:topup,consumed_messages:0}]];
      throw Error("Unexpected query: "+sql);
    },
    execute: async (sql,params) => {
      writes.push([sql,params]);
      if (sql.includes("INSERT INTO businesses")) {limit = params[9]; return [{insertId:5}];}
      if (sql.includes("INSERT INTO users")) return [{insertId:6}];
      if (sql.includes("INSERT INTO whatsapp_quota_adjustments")) changes.push(params);
      if (sql.includes("SET topup_messages=topup_messages+?")) topup += params[0];
      if (sql.includes("UPDATE businesses SET whatsapp_monthly_limit")) limit = params[0];
      return [{affectedRows:1}];
    },
  }));
  return {writes,changes,limit:()=>limit,topup:()=>topup};
}

test("creation stores allowance and audit record; invalid or unauthorized creation does not write", async () => {
  const f = fixture();
  assert.equal((await create({whatsappMonthlyLimit:-1})).status,400);
  assert.equal((await create({whatsappMonthlyLimit:250},false)).status,401);
  assert.equal(f.writes.length,0);
  assert.equal((await create({whatsappMonthlyLimit:250})).status,201);
  assert.equal(f.limit(),250);
  assert.deepEqual(f.changes[0].slice(0,5),[5,1,"2027-01-01","MONTHLY_LIMIT",250]);
});

test("edit recurring allowance and add one-off credits, with idempotent top-up replay", async () => {
  const f = fixture();
  const body = {whatsappMonthlyLimit:200,whatsappTopup:50,whatsappTopupRequestId:randomUUID()};
  assert.equal((await patch(body,false)).status,401);
  assert.equal((await patch({whatsappTopup:1})).status,400);
  assert.equal((await patch({whatsappMonthlyLimit:1000001})).status,400);
  assert.equal(f.writes.length,0);
  assert.equal((await patch(body)).status,200);
  assert.equal(f.limit(),200);
  assert.equal(f.topup(),50);
  assert.deepEqual(f.changes.map(c=>c.slice(3,5)),[["MONTHLY_LIMIT",100],["TOPUP",50]]);
  assert.equal((await patch(body)).status,200);
  assert.equal(f.topup(),50);
  assert.equal((await patch({...body,whatsappTopup:75})).status,409);
  assert.equal(f.topup(),50);
  assert.equal((await patch({whatsappTopup:25,whatsappTopupRequestId:randomUUID()})).status,200);
  assert.equal(f.topup(),75);
  assert.equal((await patch({whatsappMonthlyLimit:1000000})).status,400);
});

test("platform admin can set booking questions access when creating or editing a business", async () => {
  const f = fixture();
  assert.equal((await create({whatsappMonthlyLimit:250,bookingQuestionsEnabled:"true"})).status,201);
  const createWrite=f.writes.find(([sql])=>sql.includes("INSERT INTO businesses"));
  assert.equal(createWrite[1][10],true);
  const start=f.writes.length;
  assert.equal((await patch({bookingQuestionsEnabled:true},false)).status,401);
  assert.equal((await patch({bookingQuestionsEnabled:"true"})).status,400);
  assert.equal(f.writes.length,start);
  assert.equal((await patch({bookingQuestionsEnabled:true})).status,200);
  const enable=f.writes.at(-1);
  assert.match(enable[0],/booking_questions_version = booking_questions_version \+ IF\(booking_questions_enabled <> \?, 1, 0\)/);
  assert.deepEqual(enable[1],[true,true,5]);
  assert.equal((await patch({bookingQuestionsEnabled:false})).status,200);
  assert.deepEqual(f.writes.at(-1)[1],[false,false,5]);
});

test("platform sets receptionist allowance and cannot reduce below active account count", async () => {
  const f=fixture();
  assert.equal((await create({maxReceptionists:-1})).status,400);
  assert.equal((await create({maxReceptionists:101})).status,400);
  assert.equal((await create({maxReceptionists:"3"})).status,201);
  assert.equal(f.writes.find(([sql])=>sql.includes("INSERT INTO businesses"))[1][11],3);
  const count=f.writes.length;
  assert.equal((await patch({maxReceptionists:1})).status,409);
  assert.equal((await patch({maxReceptionists:3},false)).status,401);
  assert.equal(f.writes.length,count);
  assert.equal((await patch({maxReceptionists:4})).status,200);
  assert.match(f.writes.at(-1)[0],/max_receptionists = \?/);
  assert.deepEqual(f.writes.at(-1)[1],[4,5]);
});

test("platform admin independently configures both WhatsApp switches at business creation and edit",async()=>{
  const f=fixture();
  assert.equal((await create({whatsappRemindersEnabled:"false"})).status,400);
  assert.equal((await create({whatsappConfirmationsEnabled:true},false)).status,401);
  assert.equal((await create({})).status,201);
  let write=f.writes.find(([sql])=>sql.includes("INSERT INTO businesses"));
  assert.deepEqual(write[1].slice(12,14),[false,false]);
  assert.equal((await create({whatsappRemindersEnabled:false,whatsappConfirmationsEnabled:true})).status,201);
  write=f.writes.filter(([sql])=>sql.includes("INSERT INTO businesses")).at(-1);
  assert.deepEqual(write[1].slice(12,14),[false,true]);
  const prior=f.writes.length;
  assert.equal((await patch({whatsappRemindersEnabled:"true"})).status,400);
  assert.equal((await patch({whatsappConfirmationsEnabled:false},false)).status,401);
  assert.equal(f.writes.length,prior);
  for(const [reminders,confirmations] of [[true,true],[true,false],[false,true],[false,false]]){
    assert.equal((await patch({whatsappRemindersEnabled:reminders,whatsappConfirmationsEnabled:confirmations})).status,200);
    const [sql,values]=f.writes.at(-1);
    assert.match(sql,/whatsapp_reminders_version = whatsapp_reminders_version \+ IF\(whatsapp_reminders_enabled <> \?, 1, 0\), whatsapp_reminders_enabled = \?/);
    assert.match(sql,/whatsapp_confirmations_version = whatsapp_confirmations_version \+ IF\(whatsapp_confirmations_enabled <> \?, 1, 0\), whatsapp_confirmations_enabled = \?/);
    assert.deepEqual(values,[reminders,reminders,confirmations,confirmations,5]);
  }
  assert.equal((await patch({whatsappConfirmationsEnabled:true})).status,200);
  assert.doesNotMatch(f.writes.at(-1)[0],/whatsapp_reminders_enabled/);
});
