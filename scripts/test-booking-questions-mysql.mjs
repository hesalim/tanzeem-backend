import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";

// Empty disposable schema only. No real customer data or external calls.
test("MySQL 8 booking questions migration and transactional booking", {skip:process.env.BOOKING_QUESTIONS_MYSQL_TEST!=="1"}, async t=>{
  assert.equal(process.env.DB_HOST,"127.0.0.1");
  assert.equal(process.env.DB_NAME,"tanzeem_booking_questions_test");
  process.env.JWT_SECRET=randomUUID();
  const {default:db}=await import("../lib/db.ts");
  const pool=db.default??db;
  t.after(()=>pool.end());
  assert.equal((await pool.query("SHOW TABLES"))[0].length,0);
  const ddl=[
    "CREATE TABLE businesses (id BIGINT PRIMARY KEY, is_active BOOLEAN NOT NULL DEFAULT TRUE, subscription_expires_at DATETIME NULL)",
    "CREATE TABLE users (id BIGINT PRIMARY KEY,is_active BOOLEAN NOT NULL DEFAULT TRUE,token_version INT NOT NULL DEFAULT 0,role VARCHAR(20),business_id BIGINT)",
    "CREATE TABLE business_sites (slug VARCHAR(100) PRIMARY KEY,business_id BIGINT,is_published BOOLEAN NOT NULL DEFAULT TRUE)",
    "CREATE TABLE services (id BIGINT PRIMARY KEY,business_id BIGINT,name VARCHAR(100),price DECIMAL(10,2),duration_minutes INT,booking_type VARCHAR(20),session_type VARCHAR(20),max_participants INT,is_active BOOLEAN DEFAULT TRUE)",
    "CREATE TABLE staff (id BIGINT PRIMARY KEY,user_id BIGINT,business_id BIGINT,is_active BOOLEAN DEFAULT TRUE)",
    "CREATE TABLE staff_services (staff_id BIGINT,service_id BIGINT)",
    "CREATE TABLE business_hours (business_id BIGINT,day_of_week INT,is_open BOOLEAN,open_time TIME,close_time TIME)",
    "CREATE TABLE staff_availability (staff_id BIGINT,day_of_week INT,is_working BOOLEAN,start_time TIME,end_time TIME)",
    "CREATE TABLE staff_time_off (staff_id BIGINT,start_at DATETIME,end_at DATETIME,reason VARCHAR(100))",
    "CREATE TABLE customers (id BIGINT PRIMARY KEY AUTO_INCREMENT,business_id BIGINT,first_name VARCHAR(100),last_name VARCHAR(100),phone VARCHAR(40),email VARCHAR(200),is_active BOOLEAN DEFAULT TRUE)",
    "CREATE TABLE appointments (id BIGINT PRIMARY KEY AUTO_INCREMENT,business_id BIGINT,customer_id BIGINT,staff_id BIGINT,start_at DATETIME,end_at DATETIME,status VARCHAR(30),total_price DECIMAL(10,2),participant_count INT,session_type VARCHAR(20),max_participants INT,notes TEXT,created_by_user_id BIGINT,reservation_expires_at DATETIME NULL)",
    "CREATE TABLE appointment_services (appointment_id BIGINT,service_id BIGINT,price DECIMAL(10,2),duration_minutes INT)",
    "CREATE TABLE appointment_reminders (id BIGINT PRIMARY KEY AUTO_INCREMENT,appointment_id BIGINT,business_id BIGINT,channel VARCHAR(20),scheduled_at DATETIME,status VARCHAR(20),attempt_count INT,provider_message_id VARCHAR(255))",
  ];
  for(const statement of ddl) await pool.query(statement+" ENGINE=InnoDB");
  for(const name of ["20261228_whatsapp.sql","20270101_whatsapp_quota.sql","20270101_booking_questions.sql","20270101_whatsapp_quota_confirmations.sql"]){
    const migration=await readFile(new URL("../database/migrations/"+name,import.meta.url),"utf8");
    for(const statement of migration.split(";").filter(s=>s.trim())) await pool.query(statement);
  }
  await pool.query("INSERT INTO businesses(id,whatsapp_reminders_enabled,whatsapp_confirmations_enabled) VALUES(2,TRUE,TRUE),(9,FALSE,FALSE)");
  await pool.query("INSERT INTO users(id,role,business_id) VALUES(1,'OWNER',2),(8,'STAFF',2),(9,'OWNER',9)");
  await pool.query("INSERT INTO business_sites VALUES('synthetic',2,TRUE)");
  await pool.query("INSERT INTO services VALUES(7,2,'Workshop',20,60,'INDIVIDUAL','PRIVATE',NULL,TRUE),(99,9,'Foreign',30,60,'INDIVIDUAL','PRIVATE',NULL,TRUE)");
  await pool.query("INSERT INTO staff VALUES(6,8,2,TRUE)");
  await pool.query("INSERT INTO staff_services VALUES(6,7)");
  for(let i=0;i<=7;i++){
    await pool.query("INSERT INTO business_hours VALUES(2,?,TRUE,'09:00:00','18:00:00')",[i]);
    await pool.query("INSERT INTO staff_availability VALUES(6,?,TRUE,'09:00:00','18:00:00')",[i]);
  }
  const {GET:load,PUT:save}=await import("../app/api/business/booking-questions/route.ts");
  const {POST:book}=await import("../app/api/public/business/[slug]/book/route.ts");
  const {GET:answers}=await import("../app/api/appointments/[id]/booking-answers/route.ts");
  const request=(method,body,businessId=2,role="OWNER",userId=1,staffId=null)=>new Request("https://example.invalid",{
    method,headers:{authorization:"Bearer "+jwt.sign({userId,businessId,staffId,role},process.env.JWT_SECRET),"content-type":"application/json"},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  const disabled=await (await load(request("GET"))).json();
  assert.deepEqual(disabled.questions,[]);assert.equal(disabled.enabled,false);
  await pool.query("UPDATE businesses SET booking_questions_enabled=TRUE WHERE id=2");
  const question={label:"Drink?",type:"SINGLE_CHOICE",required:true,options:["Wine","Juice"],serviceIds:[7]};
  assert.equal((await save(request("PUT",{version:0,questions:[{...question,serviceIds:[99]}]}))).status,400);
  const saved=await save(request("PUT",{version:0,questions:[question]}));
  assert.equal(saved.status,200);
  const {version,questions:[q]}=await saved.json();
  assert.equal(version,1);
  const bookingBody={firstName:"Synthetic",phone:"TEST",staffId:6,serviceId:7,startAt:"2099-01-05 10:00:00",bookingQuestionsVersion:version};
  const slug={params:Promise.resolve({slug:"synthetic"})};
  assert.equal((await book(request("POST",{...bookingBody,bookingAnswers:{}}),slug)).status,400);
  assert.equal(Number((await pool.query("SELECT COUNT(*) n FROM appointments"))[0][0].n),0);
  const booked=await book(request("POST",{...bookingBody,bookingAnswers:{[q.id]:"Juice"}}),slug);
  assert.equal(booked.status,201,await booked.clone().text());
  const {appointmentId}=await booked.json();
  const id={params:Promise.resolve({id:String(appointmentId)})};
  const snapshot=await (await answers(request("GET"),id)).json();
  assert.deepEqual(snapshot.answers,[{questionId:q.id,label:"Drink?",type:"SINGLE_CHOICE",value:"Juice"}]);
  assert.equal((await answers(request("GET",undefined,9,"OWNER",9),id)).status,404);
  assert.equal((await answers(request("GET",undefined,2,"STAFF",8,6),id)).status,200);
  assert.equal((await save(request("PUT",{version,questions:[]}))).status,200);
  assert.deepEqual((await (await answers(request("GET"),id)).json()).answers,snapshot.answers);
  assert.equal(Number((await pool.query("SELECT COUNT(*) n FROM appointment_reminders"))[0][0].n),2);
  assert.equal(Number((await pool.query("SELECT COUNT(*) n FROM appointment_reminders WHERE message_type='CONFIRMATION'"))[0][0].n),1);
  assert.equal((await book(request("POST",{...bookingBody,startAt:"2099-01-05 12:00:00",bookingAnswers:{[q.id]:"Juice"}}),slug)).status,409);
  assert.equal(Number((await pool.query("SELECT COUNT(*) n FROM appointments"))[0][0].n),1);
});
