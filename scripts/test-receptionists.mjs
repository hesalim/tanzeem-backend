import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import db from "../lib/db.ts";
import { receptionistMayAccess, canScheduleTeam } from "../lib/permissions.ts";
import { getAuthUser, requireActiveUser } from "../lib/auth.ts";
import { GET as list, POST as create } from "../app/api/receptionists/route.ts";
import { PATCH as change } from "../app/api/receptionists/[id]/route.ts";
import { POST as login } from "../app/api/auth/login/route.ts";
import { GET as getFinance } from "../app/api/finances/route.ts";
import { GET as getExpenses } from "../app/api/expenses/route.ts";
import { GET as getBusiness } from "../app/api/business/route.ts";
import { GET as getEvents } from "../app/api/events/route.ts";
import { POST as addService } from "../app/api/services/route.ts";
import { POST as addStaff } from "../app/api/staff/route.ts";
import { GET as getForm } from "../app/api/business/booking-questions/route.ts";
import { GET as getAnswers } from "../app/api/appointments/[id]/booking-answers/route.ts";
import { GET as getStaff } from "../app/api/staff/route.ts";
import { GET as adminList } from "../app/api/admin/businesses/[id]/receptionists/route.ts";

const pool=db.default??db;
const secret=randomUUID();
process.env.JWT_SECRET=secret;
const token=(claims={})=>jwt.sign({userId:1,businessId:2,staffId:null,role:"OWNER",tokenVersion:0,...claims},secret);
const req=(path,method="GET",body,claims={})=>new Request("https://example.invalid"+path,{method,headers:{authorization:"Bearer "+token(claims),"content-type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
const params=id=>({params:Promise.resolve({id:String(id)})});
const receptionist={role:"RECEPTIONIST",userId:10};
afterEach(()=>mock.restoreAll());

test("explicit role policy allows scheduling, read-only directories and own profile only",()=>{
  for(const [method,path] of [
    ["GET","/api/appointments"],["POST","/api/appointments"],["PUT","/api/appointments/3"],["PATCH","/api/appointments/3"],["GET","/api/appointments/3/booking-answers"],["GET","/api/customers"],["POST","/api/customers"],["PUT","/api/customers/3"],["GET","/api/staff"],["GET","/api/staff-services"],["GET","/api/staff-availability"],["GET","/api/staff-time-off"],["GET","/api/slots"],["PATCH","/api/profile"]
  ]) assert.equal(receptionistMayAccess(method,path),true,path);
  for(const [method,path] of [["GET","/api/finances"],["GET","/api/events"],["POST","/api/staff"],["PUT","/api/services/3"],["GET","/api/business"],["POST","/api/receptionists"],["GET","/api/admin/businesses"],["GET","/api/future-endpoint"]]) assert.equal(receptionistMayAccess(method,path),false,path);
  assert.equal(canScheduleTeam("RECEPTIONIST"),true);
  assert.equal(canScheduleTeam("OWNER"),true);
  assert.equal(canScheduleTeam("STAFF"),false);
});
test("actual restricted endpoints reject a valid receptionist bearer before SQL",async()=>{
  mock.method(pool,"query",async()=>{throw Error("restricted database read");});
  mock.method(pool,"getConnection",async()=>({rollback:async()=>{},release:()=>{}}));
  for (const [handler,path,method] of [[getFinance,"/api/finances","GET"],[getExpenses,"/api/expenses","GET"],[getBusiness,"/api/business","GET"],[getEvents,"/api/events","GET"],[addService,"/api/services","POST"],[addStaff,"/api/staff","POST"],[getForm,"/api/business/booking-questions","GET"],[list,"/api/receptionists","GET"]]) {
    assert.equal((await handler(req(path,method,method==="POST"?{}:undefined,receptionist))).status,403,path);
  }
  assert.equal((await adminList(req("/api/admin/businesses/2/receptionists","GET",undefined,receptionist),params(2))).status,401);
});
test("staff directory and booking answers are read-only and scoped to the receptionist business",async()=>{
  mock.method(pool,"query",async(sql,p)=>{
    if(sql.includes("FROM users")) return [[{id:10,role:"RECEPTIONIST",business_id:2,token_version:0}]];
    if(sql.includes("FROM businesses")) return [[{id:2}]];
    if(sql.includes("FROM staff")) {assert.deepEqual(p,[2]);assert.doesNotMatch(sql,/email|phone|user_id/);return [[{id:3,first_name:"Provider"}]];}
    if(sql.includes("FROM appointments")) {assert.deepEqual(p,[12,2]);return [[{booking_answers:null}]];}
    throw Error(sql);
  });
  assert.equal((await getStaff(req("/api/staff","GET",undefined,receptionist))).status,200);
  assert.equal((await getAnswers(req("/api/appointments/12/booking-answers","GET",undefined,receptionist),params(12))).status,200);
});
test("current DB role, business, active state and token version must match",async()=>{
  let row={id:10,role:"RECEPTIONIST",business_id:2,token_version:0};
  mock.method(pool,"query",async(sql)=>sql.includes("FROM users")?[row?[row]:[]]:[[{id:2}]]);
  const auth=getAuthUser(req("/api/appointments","GET",undefined,receptionist));
  await requireActiveUser(auth);
  for(const other of [{role:"STAFF"},{business_id:3},{token_version:1}]){
    row={id:10,role:"RECEPTIONIST",business_id:2,token_version:0,...other};
    await assert.rejects(requireActiveUser(auth),/UNAUTHORIZED/);
  }
  row=null;
  await assert.rejects(requireActiveUser(auth),/ACCOUNT_INACTIVE/);
  assert.throws(()=>getAuthUser(req("/api/appointments","GET",undefined,{...receptionist,staffId:5})),/UNAUTHORIZED/);
});
test("login gives receptionist no provider identity and uses latest token version",async()=>{
  const hash=await bcrypt.hash("synthetic1234",4);
  mock.method(pool,"query",async(sql)=>{
    if(sql.includes("FROM users"))return [[{id:10,email:"r@example.invalid",business_id:2,role:"RECEPTIONIST",is_active:1,token_version:5,password_hash:hash,first_name:"Desk"}]];
    if(sql.includes("FROM businesses"))return [[{id:2}]];
    throw Error("Receptionist must not look up a provider.");
  });
  const response=await login(req("/api/auth/login","POST",{email:"r@example.invalid",password:"synthetic1234"}));
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.user.staffId,null);
  const claims=jwt.verify(result.token,secret);
  assert.deepEqual([claims.role,claims.businessId,claims.staffId,claims.tokenVersion],["RECEPTIONIST",2,null,5]);
});
test("owner creates only receptionist accounts, respects quota, revokes sessions and cannot touch foreign users",async()=>{
  const accounts=[{id:99,business_id:9,role:"RECEPTIONIST",is_active:1,email:"foreign@example.invalid"},{id:1,business_id:2,role:"OWNER",is_active:1,token_version:0}];
  let locked=false, commits=0;
  const count=()=>accounts.filter(a=>a.business_id===2&&a.role==="RECEPTIONIST"&&a.is_active).length;
  mock.method(pool,"query",async(sql,p)=>{
    if(sql.includes("FROM users")&&sql.includes("WHERE id = ?")) return [accounts.filter(a=>a.id===p[0]&&a.is_active)];
    if(sql.includes("max_receptionists"))return [[{max_receptionists:1}]];
    if(sql.includes("FROM businesses"))return [[{id:2}]];
    if(sql.includes("FROM users"))return [accounts.filter(a=>a.business_id===p[0]&&a.role==="RECEPTIONIST").map(({password_hash,...item})=>item)];
    throw Error(sql);
  });
  mock.method(pool,"getConnection",async()=>({
    beginTransaction:async()=>{locked=false;},rollback:async()=>{locked=false;},release:()=>{},commit:async()=>{assert.ok(locked);commits++;locked=false;},
    query:async(sql,p)=>{
      if(sql.includes("FROM businesses")){assert.match(sql,/FOR UPDATE/);assert.deepEqual(p,[2]);locked=true;return [[{id:2,max_receptionists:1}]];}
      assert.ok(locked);
      if(sql.includes("COUNT(*)"))return [[{active_receptionists:count()}]];
      if(sql.includes("FROM users"))return [accounts.filter(a=>a.id===p[0]&&a.business_id===p[1]&&a.role==="RECEPTIONIST")];
      throw Error(sql);
    },
    execute:async(sql,p)=>{
      assert.ok(locked);
      if(sql.includes("INSERT INTO users")){
        assert.match(sql,/'RECEPTIONIST'/);assert.equal(p[0],2);
        const item={id:accounts.length+100,business_id:p[0],first_name:p[1],last_name:p[2],email:p[3],phone:p[4],password_hash:p[5],role:"RECEPTIONIST",is_active:1,token_version:0};
        accounts.push(item);return [{insertId:item.id}];
      }
      const item=accounts.find(a=>a.id===p.at(-2)&&a.business_id===p.at(-1)&&a.role==="RECEPTIONIST");
      assert.ok(item);
      if(sql.includes("is_active=FALSE")){item.is_active=0;item.token_version++;}
      else if(sql.includes("is_active=TRUE"))item.is_active=1;
      else if(sql.includes("password_hash")){item.password_hash=p[0];item.token_version++;}
      else throw Error(sql);
      return [{affectedRows:1}];
    }
  }));
  const add=email=>create(req("/api/receptionists","POST",{firstName:"Desk",email,maxReceptionists:100,businessId:9,role:"OWNER"}));
  const action=(id,action)=>change(req("/api/receptionists/"+id,"PATCH",{action}),params(id));
  const response=await add("desk@example.invalid");
  assert.equal(response.status,201);
  assert.equal(response.headers.get("cache-control"),"no-store");
  const first=await response.json();
  const account=accounts.find(a=>a.id===first.userId);
  assert.ok(await bcrypt.compare(first.temporaryPassword,account.password_hash));
  assert.equal((await add("second@example.invalid")).status,409);
  assert.equal((await action(99,"DEACTIVATE")).status,404);
  assert.equal((await action(1,"DEACTIVATE")).status,404);
  assert.equal((await action(first.userId,["ACTIVATE"])).status,400);
  assert.equal((await action(first.userId,"DEACTIVATE")).status,200);
  assert.equal(account.token_version,1);
  const secondResponse=await add("second@example.invalid");
  assert.equal(secondResponse.status,201);
  const second=await secondResponse.json();
  assert.equal((await action(first.userId,"ACTIVATE")).status,409);
  assert.equal((await action(second.userId,"DEACTIVATE")).status,200);
  assert.equal((await action(first.userId,"ACTIVATE")).status,200);
  assert.equal(account.token_version,1);
  const reset=await (await action(first.userId,"RESET_PASSWORD")).json();
  assert.equal(account.token_version,2);
  assert.notEqual(reset.temporaryPassword,first.temporaryPassword);
  assert.ok(await bcrypt.compare(reset.temporaryPassword,account.password_hash));
  const listing=await (await list(req("/api/receptionists"))).json();
  assert.equal(listing.active,1);
  assert.equal(listing.remaining,0);
  assert.equal(listing.accounts.length,2);
  assert.ok(listing.accounts.every(a=>!("password_hash" in a)));
  assert.equal(commits,6);
});
