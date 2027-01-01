import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";

// Never use a production or existing schema. Synthetic records only.
test("MySQL 8 migration, concurrent receptionist seats and session revocation",
  {skip:process.env.RECEPTIONIST_MYSQL_TEST!=="1"}, async t=>{
  assert.equal(process.env.DB_HOST,"127.0.0.1");
  assert.equal(process.env.DB_NAME,"tanzeem_receptionist_test");
  process.env.JWT_SECRET=randomUUID();
  const {default:db}=await import("../lib/db.ts");
  const pool=db.default??db;
  t.after(()=>pool.end());
  assert.equal((await pool.query("SHOW TABLES"))[0].length,0);
  await pool.query("CREATE TABLE businesses (id BIGINT PRIMARY KEY,is_active BOOLEAN DEFAULT TRUE,subscription_expires_at DATETIME NULL) ENGINE=InnoDB");
  await pool.query(`CREATE TABLE users (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,business_id BIGINT NULL,first_name VARCHAR(100),
    last_name VARCHAR(100),email VARCHAR(150) UNIQUE,phone VARCHAR(30),password_hash VARCHAR(255),
    role ENUM('SUPER_ADMIN','OWNER','STAFF') NOT NULL,is_active BOOLEAN DEFAULT TRUE,
    token_version INT NOT NULL DEFAULT 0,created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES businesses(id)
  ) ENGINE=InnoDB`);
  const migration=await readFile(new URL("../database/migrations/20270101_receptionists.sql",import.meta.url),"utf8");
  for(const statement of migration.split(";").filter(s=>s.trim())) await pool.query(statement);
  await pool.query("INSERT INTO businesses(id,max_receptionists) VALUES(2,1),(9,1)");
  await pool.query("INSERT INTO users(id,business_id,role,first_name,email) VALUES(1,2,'OWNER','Owner','owner@example.invalid'),(8,9,'OWNER','Other','other@example.invalid')");
  const {GET,POST}=await import("../app/api/receptionists/route.ts");
  const {PATCH}=await import("../app/api/receptionists/[id]/route.ts");
  const {POST:login}=await import("../app/api/auth/login/route.ts");
  const {getAuthUser,requireActiveUser}=await import("../lib/auth.ts");
  const request=(path,method,body,userId=1,businessId=2)=>new Request("https://example.invalid"+path,{
    method,headers:{authorization:"Bearer "+jwt.sign({userId,businessId,role:"OWNER",staffId:null},process.env.JWT_SECRET),"content-type":"application/json"},
    ...(body===undefined?{}:{body:JSON.stringify(body)})
  });
  const create=email=>POST(request("/api/receptionists","POST",{firstName:"Desk",email}));
  const responses=await Promise.all([create("one@example.invalid"),create("two@example.invalid")]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[201,409]);
  const account=await responses.find(r=>r.status===201).json();
  const signIn=await login(request("/api/auth/login","POST",{email:account.email,password:account.temporaryPassword}));
  assert.equal(signIn.status,200);
  const session=await signIn.json();
  const auth=getAuthUser(new Request("https://example.invalid/api/appointments",{headers:{authorization:"Bearer "+session.token}}));
  await requireActiveUser(auth);
  const action=(id,action,userId=1,businessId=2)=>PATCH(request("/api/receptionists/"+id,"PATCH",{action},userId,businessId),{params:Promise.resolve({id:String(id)})});
  assert.equal((await action(account.userId,"DEACTIVATE",8,9)).status,404);
  assert.equal((await action(account.userId,"DEACTIVATE")).status,200);
  await assert.rejects(requireActiveUser(auth),/ACCOUNT_INACTIVE/);
  const other=await create("third@example.invalid");
  assert.equal(other.status,201);
  assert.equal((await action(account.userId,"ACTIVATE")).status,409);
  assert.equal((await action((await other.json()).userId,"DEACTIVATE")).status,200);
  assert.equal((await action(account.userId,"ACTIVATE")).status,200);
  await assert.rejects(requireActiveUser(auth),/UNAUTHORIZED/);
  const listing=await (await GET(request("/api/receptionists","GET"))).json();
  assert.equal(listing.active,1);
  assert.equal(listing.remaining,0);
  assert.equal(listing.accounts.length,2);
});
