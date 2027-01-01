import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import db from "../lib/db.ts";
import { normalizeQuestions, applicableQuestions, validateBookingAnswers } from "../lib/bookingQuestions.ts";
import { GET as loadForm, PUT as saveForm } from "../app/api/business/booking-questions/route.ts";
import { GET as getAnswers } from "../app/api/appointments/[id]/booking-answers/route.ts";
import { GET as getPublicBusiness } from "../app/api/public/business/[slug]/route.ts";
import { POST as book } from "../app/api/public/business/[slug]/book/route.ts";

const pool = db.default ?? db;
const draft=(label,type,required=true,options=[],serviceIds=[])=>({label,type,required,options,serviceIds});
const questions=normalizeQuestions([
  draft("Drink","SINGLE_CHOICE",true,["Wine","Juice"],[7]),
  draft("Snacks","MULTI_CHOICE",false,["Crackers","Cheese"]),
  draft("Water?","YES_NO"),
  draft("Name on gift","SHORT_TEXT",false),
  draft("Extra requests","LONG_TEXT",false),
],[],new Set([7,8]));
const [drink,snacks,water,gift,notes]=questions;
const form={enabled:true,version:3,questions};
const allAnswers={
  [drink.id]:"Wine",[snacks.id]:["Crackers","Cheese"],[water.id]:false,
  [gift.id]:"  Happy birthday! ",[notes.id]:"A table for two.",
};
const row=(f=form)=>({booking_questions_enabled:Number(f.enabled),booking_questions_version:f.version,booking_questions:JSON.stringify(f.questions)});
const invalid=(fn,status=400)=>assert.throws(fn,e=>e.status===status);
afterEach(()=>mock.restoreAll());

test("normalize all five types, stable IDs, service scope and ordered questions",()=>{
  const next=normalizeQuestions([...questions].reverse(),questions,new Set([7,8]));
  assert.deepEqual(next.map(q=>q.id),questions.map(q=>q.id).reverse());
  assert.deepEqual(applicableQuestions(form,8).map(q=>q.id),[snacks.id,water.id,gift.id,notes.id]);
  assert.deepEqual(applicableQuestions({...form,enabled:false},7),[]);
});
test("reject unsupported fields, stale ID, foreign services and invalid or duplicate options",()=>{
  for (const q of [
    {...drink,id:"foreign"}, {...drink,serviceIds:[99]}, {...drink,label:" "},
    {...drink,type:"INVALID"}, {...drink,required:"true"}, {...drink,options:["One"]},
    {...drink,options:["Wine"," wine "]}, {...drink,options:["A","x".repeat(101)]},
  ]) invalid(()=>normalizeQuestions([q],questions,new Set([7,8])));
  invalid(()=>normalizeQuestions([drink,drink],questions,new Set([7])));
  invalid(()=>normalizeQuestions(Array.from({length:21},()=>draft("x","SHORT_TEXT")),[],new Set()));
});
test("all answer types validated, false is a valid required answer, snapshots preserve text",()=>{
  const answers=validateBookingAnswers(form,7,3,allAnswers);
  assert.deepEqual(answers.map(a=>a.value),["Wine",["Crackers","Cheese"],false,"Happy birthday!","A table for two."]);
  assert.equal(answers[0].label,"Drink");
  assert.deepEqual(validateBookingAnswers(form,8,3,{[water.id]:false}),[{questionId:water.id,label:"Water?",type:"YES_NO",value:false}]);
});
test("required value, stale version, tampered choices, unrelated and cross-service IDs rejected",()=>{
  for (const input of [
    {[drink.id]:"Wine"}, {...allAnswers,[drink.id]:"Beer"}, {...allAnswers,[water.id]:"false"},
    {...allAnswers,[snacks.id]:["Crackers","Crackers"]}, {...allAnswers,[snacks.id]:["Other"]},
    {...allAnswers,[gift.id]:"x".repeat(251)}, {...allAnswers,[notes.id]:"x".repeat(2001)},
    {...allAnswers,foreign:"x"}, [...Object.values(allAnswers)],
  ]) invalid(()=>validateBookingAnswers(form,7,3,input));
  invalid(()=>validateBookingAnswers(form,8,3,allAnswers));
  invalid(()=>validateBookingAnswers(form,7,2,allAnswers),409);
  invalid(()=>validateBookingAnswers(form,7,undefined,undefined),409);
});
test("disabled and empty forms accept legacy booking, never accept stale answers",()=>{
  assert.deepEqual(validateBookingAnswers({...form,enabled:false},7,undefined,undefined),[]);
  assert.deepEqual(validateBookingAnswers({...form,questions:[]},7,undefined,undefined),[]);
  invalid(()=>validateBookingAnswers({...form,enabled:false,version:4},7,3,allAnswers),409);
  invalid(()=>validateBookingAnswers({...form,enabled:false},7,3,allAnswers));
});

const secret="synthetic-booking-questions-test-secret";
process.env.JWT_SECRET=secret;
const identities=new Map();
let nextUser=1;
const bearer=(role="OWNER",businessId=2,staffId=null)=> {const userId=nextUser++;identities.set(userId,{id:userId,token_version:0,role,business_id:businessId});return "Bearer "+jwt.sign({userId,businessId,staffId,role},secret);};
const apiRequest=(method,body,authorization=bearer())=> new Request("https://example.invalid",{method,headers:{authorization,"content-type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
const params={params:Promise.resolve({id:"12"})};
function authFixture(extraQuery) {
  mock.method(pool,"query",async(sql,p)=>{
    if (sql.includes("FROM users")) return [[identities.get(p[0])]];
    if (sql.includes("SELECT id")&&sql.includes("FROM businesses")) return [[{id:p[0]}]];
    if (sql.includes("FROM staff")) return [[{id:p[0]}]];
    return extraQuery(sql,p);
  });
}
test("owner GET and PUT are business scoped; staff cannot manage form; save is version checked",async()=>{
  authFixture(async(sql,p)=>{
    assert.deepEqual(p,[2]);
    if(sql.includes("booking_questions_enabled")) return [[row()]];
    if(sql.includes("FROM services")) return [[{id:7,name:"Workshop",is_active:1}]];
    throw Error(sql);
  });
  let current=form, writes=0, commits=0;
  mock.method(pool,"getConnection",async()=>({
    beginTransaction:async()=>{},rollback:async()=>{},release:()=>{},
    commit:async()=>{commits++;},
    query:async(sql,p)=>{
      assert.deepEqual(p,[2]);
      return sql.includes("booking_questions_enabled")?[[row(current)]]:[[{id:7}]];
    },
    execute:async(sql,p)=>{
      assert.equal(p[1],2);
      assert.match(sql,/booking_questions_version=booking_questions_version\+1/);
      current={...current,version:current.version+1,questions:JSON.parse(p[0])};writes++;
    },
  }));
  assert.equal((await loadForm(apiRequest("GET",undefined,""))).status,401);
  assert.equal((await loadForm(apiRequest("GET",undefined,bearer("STAFF",2,6)))).status,403);
  const loaded=await loadForm(apiRequest("GET"));
  assert.equal((await loaded.json()).version,3);
  assert.equal((await saveForm(apiRequest("PUT",{version:3,questions:[{...drink,serviceIds:[99]}]}))).status,400);
  assert.equal(writes,0);
  const saved=await saveForm(apiRequest("PUT",{version:3,questions:[drink]}));
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).version,4);
  assert.equal(commits,1);
  assert.equal((await saveForm(apiRequest("PUT",{version:3,questions:[]}))).status,409);
  current={...current,enabled:false,version:5};
  assert.equal((await saveForm(apiRequest("PUT",{version:5,questions:[]}))).status,403);
  assert.equal(writes,1);
});
test("appointment responses never cross business or staff scope",async()=>{
  const snapshot=validateBookingAnswers(form,7,3,allAnswers);
  authFixture(async(sql,p)=>{
    assert.match(sql,/WHERE id=\? AND business_id=\?/);
    if(p[1]!==2 || (p.length===3 && p[2]!==8)) return [[]];
    return [[{booking_answers:JSON.stringify(snapshot)}]];
  });
  assert.equal((await getAnswers(apiRequest("GET",undefined,bearer("OWNER",9)),params)).status,404);
  assert.equal((await getAnswers(apiRequest("GET",undefined,bearer("STAFF",2,9)),params)).status,404);
  assert.equal((await getAnswers(apiRequest("GET",undefined,bearer("CUSTOMER",2)),params)).status,401);
  const r=await getAnswers(apiRequest("GET",undefined,bearer("STAFF",2,8)),params);
  assert.equal(r.status,200);
  assert.deepEqual((await r.json()).answers,snapshot);
});

const bookingRequest=(answers=allAnswers,version=3)=>apiRequest("POST",{
  firstName:"Sam",phone:"synthetic",staffId:6,serviceId:7,startAt:"2099-01-05 10:00:00",
  bookingAnswers:answers,bookingQuestionsVersion:version,
},"");
const bookingParams={params:Promise.resolve({slug:"studio"})};
function bookingFixture({failSnapshot=false,activeForm=form}={}) {
  const writes=[];
  let commit=0,rollback=0;
  mock.method(pool,"getConnection",async()=>({
    beginTransaction:async()=>{},commit:async()=>{commit++;},rollback:async()=>{rollback++;},release:()=>{},
    query:async(sql,p)=>{
      if(sql.includes("FROM business_sites")) return [[{business_id:2}]];
      if(sql.includes("booking_questions_enabled")) {assert.deepEqual(p,[2]);assert.match(sql,/FOR UPDATE/);return [[row(activeForm)]];}
      if(sql.includes("FROM staff_services")) return [[{service_id:7}]];
      if(sql.includes("FROM staff_availability")) return [[{is_working:1,start_time:"09:00:00",end_time:"18:00:00"}]];
      if(sql.includes("FROM staff_time_off")) return [[]];
      if(sql.includes("FROM staff")) return [[{id:6}]];
      if(sql.includes("FROM services")) return [[{id:7,price:20,duration_minutes:60,booking_type:"INDIVIDUAL",session_type:"PRIVATE",max_participants:null}]];
      if(sql.includes("FROM business_hours")) return [[{is_open:1,open_time:"09:00:00",close_time:"18:00:00"}]];
      if(sql.includes("FROM appointments")) return [[]];
      if(sql.includes("FROM customers")) return [[{id:4}]];
      throw Error(sql);
    },
    execute:async(sql,p)=>{
      writes.push([sql,p]);
      if(sql.includes("INSERT INTO appointments")) return [{insertId:12}];
      if(failSnapshot && sql.includes("SET booking_answers")) throw Error("Synthetic write failure");
      return [{affectedRows:1}];
    },
  }));
  return {writes,commits:()=>commit,rollbacks:()=>rollback};
}
test("public booking writes snapshot, appointment, reminder and confirmation before one commit",async()=>{
  const f=bookingFixture();
  const r=await book(bookingRequest(),bookingParams);
  assert.equal(r.status,201,await r.clone().text());
  assert.equal(f.commits(),1);
  assert.equal(f.rollbacks(),0);
  assert.ok(f.writes.some(([sql])=>sql.includes("INSERT INTO appointments")));
  const jobs=f.writes.filter(([sql])=>sql.includes("INSERT INTO appointment_reminders"));
  assert.equal(jobs.length,2);
  assert.match(jobs[0][0],/'REMINDER'/);
  assert.match(jobs[1][0],/'CONFIRMATION'/);
  assert.deepEqual(jobs[1][1],[12,2]);
  const snapshot=f.writes.find(([sql])=>sql.includes("SET booking_answers"))[1];
  assert.deepEqual(JSON.parse(snapshot[0]),validateBookingAnswers(form,7,3,allAnswers));
  assert.deepEqual(snapshot.slice(1),[12,2]);
});
test("missing or stale answers fail before any writes; no reminder/appointment created",async()=>{
  const f=bookingFixture();
  const missing=await book(bookingRequest({[water.id]:true}),bookingParams);
  assert.equal(missing.status,400);
  const stale=await book(bookingRequest(allAnswers,2),bookingParams);
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).code,"BOOKING_FORM_CHANGED");
  assert.equal(f.writes.length,0);
  assert.equal(f.commits(),0);
  assert.equal(f.rollbacks(),2);
});
test("failed answer write rolls back the whole booking",async()=>{
  const f=bookingFixture({failSnapshot:true});
  mock.method(console,"error",()=>{});
  assert.equal((await book(bookingRequest(),bookingParams)).status,500);
  assert.equal(f.commits(),0);
  assert.equal(f.rollbacks(),1);
});
test("legacy booking for a disabled business still works and has no answer record",async()=>{
  const f=bookingFixture({activeForm:{...form,enabled:false}});
  const r=await book(apiRequest("POST",{firstName:"Sam",phone:"synthetic",staffId:6,serviceId:7,startAt:"2099-01-05 10:00:00"},""),bookingParams);
  assert.equal(r.status,201);
  assert.equal(f.commits(),1);
  assert.ok(!f.writes.some(([sql])=>sql.includes("SET booking_answers")));
});

test("public business endpoint exposes only applicable enabled question definitions, never customer answers",async()=>{
  let active=form;
  mock.method(pool,"query",async(sql,p)=>{
    if(sql.includes("FROM business_sites")) return [[{site_id:1,business_id:2,slug:"studio",...row(active)}]];
    if(sql.includes("FROM services")||sql.includes("FROM staff")||sql.includes("FROM business_site_gallery")) return [[]];
    throw Error(sql);
  });
  const request=()=>new Request("https://example.invalid/api/public/business/studio?serviceId=8");
  const result=await getPublicBusiness(request(),{params:Promise.resolve({slug:"studio"})});
  assert.equal(result.status,200);
  const data=await result.json();
  assert.equal(data.bookingQuestionsVersion,3);
  assert.deepEqual(data.bookingQuestions.map(q=>q.id),[snacks.id,water.id,gift.id,notes.id]);
  assert.equal("bookingAnswers" in data,false);
  active={...form,enabled:false,version:4};
  const disabled=await getPublicBusiness(request(),{params:Promise.resolve({slug:"studio"})});
  assert.deepEqual((await disabled.json()).bookingQuestions,[]);
});
