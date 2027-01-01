import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { POST as run } from "../app/api/reminders/route.ts";
import { POST as receive, GET } from "../app/api/webhooks/whatsapp/route.ts";
import db from "../lib/db.ts";
import { parseWhatsAppAllowance, nextWhatsAppAttemptState, holdsWhatsAppCredit } from "../lib/whatsappQuota.ts";
const pool = db.default ?? db;

const secret = randomUUID();
Object.assign(process.env, {
  WHATSAPP_APP_SECRET: randomUUID(),
  WHATSAPP_BUSINESS_ACCOUNT_ID: "123",
  WHATSAPP_PHONE_NUMBER_ID: "456",
  WHATSAPP_ACCESS_TOKEN: randomUUID(),
  WHATSAPP_TEMPLATE_LANGUAGE: "en",
  WHATSAPP_TEMPLATE_APPROVED: "true",
  WHATSAPP_CONFIRMATION_TEMPLATE_LANGUAGE: "en_US",
  WHATSAPP_CONFIRMATION_TEMPLATE_APPROVED: "true",
  WHATSAPP_API_VERSION: "v23.0",
  WHATSAPP_SEND_ENABLED: "true",
  WHATSAPP_TEST_MODE: "false",
  REMINDER_CRON_SECRET: secret,
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: randomUUID(),
});
afterEach(() => mock.restoreAll());
const request = (key = secret) =>
  new Request("https://example.invalid", {
    method: "POST",
    headers: { "x-cron-secret": key },
  });
function setup({
  consent = true,
  count = 0,
  phone = "+1 202 555 0101",
  code = 200,
  limit = 10,
  alreadyUsed = 0,
  jobs = [{ id: "1", type: "REMINDER" }],
} = {}) {
  const calls = [],
    writes = [];
  const claimed = new Set(), cancelled = new Set();
  let committed = false;
  const row = {
    phone,
    attempt_count: count,
    business_id: 5,
    customer_id: 6,
    first_name: "Sam",
    name: "Studio",
    services: "Cut",
    day_label: "30 December 2026",
    time_label: "3:00 PM",
  };
  mock.method(pool, "query", async (sql, types) => {
    assert.match(sql,/message_type IN/);
    return [jobs.filter(job=>types.includes(job.type) && !claimed.has(job.id) && !cancelled.has(job.id)).map(job=>({reminder_id:job.id,message_type:job.type}))];
  });
  const usage = new Map([[5,alreadyUsed]]);
  const used = id=>usage.get(id)??0;
  const attempts = new Map();
  let queue = Promise.resolve();
  // Serialize fake transactions; the real MySQL test exercises actual lock contention.
  mock.method(pool, "getConnection", async () => {
    let unlock, currentJob;
    return {
      beginTransaction: async () => {
        const previous = queue;
        queue = new Promise(resolve => { unlock = resolve; });
        await previous;
      },
      rollback: async () => { unlock?.(); },
      release: () => {},
      commit: async () => {
        committed = true;
        unlock?.();
      },
      query: async (sql, params) => {
        if (sql.includes("whatsapp_reminder_consent") || sql.includes("whatsapp_confirmation_consent")) {
          assert.equal(sql.includes("whatsapp_confirmation_consent"),currentJob.type==="CONFIRMATION");
          assert.deepEqual(params, [currentJob.business??5, currentJob.customer??6, "12025550101"]);
          return [(currentJob.consent??consent) ? [{}] : []];
        }
        if (sql.includes("FROM appointment_reminders r")) {
          assert.match(sql, /a.status='CONFIRMED' AND a.start_at>NOW\(\)/);
          assert.match(sql, /r.feature_version=b.whatsapp_reminders_version/);
          assert.match(sql, /r.feature_version=b.whatsapp_confirmations_version/);
          assert.match(sql, /r.send_before>NOW\(\)/);
          currentJob=jobs.find(job=>job.id===params[0]&&job.type===params[1]);
          if(!currentJob || claimed.has(currentJob.id) || cancelled.has(currentJob.id) || currentJob.enabled===false || currentJob.expired || currentJob.cancelled || currentJob.stale) return [[]];
          return [[{...row,business_id:currentJob.business??5,customer_id:currentJob.customer??6}]];
        }
        if (sql.includes("SELECT whatsapp_monthly_limit")) return [[{ whatsapp_monthly_limit: currentJob?.limit??limit }]];
        if (sql.includes("UTC_DATE()")) return [[{ month_start: "2027-01-01" }]];
        if (sql.includes("FROM whatsapp_usage_months")) return [[{ topup_messages: 0, consumed_messages: used(params[0]) }]];
        if (sql.includes("FROM whatsapp_message_attempts")) {
          if (sql.includes("provider_message_id=? OR")) {
            return [[...attempts.values()].filter(a => a.provider_message_id === params[0] ||
              (a.attempt_id === params[1] && a.provider_message_id === null))];
          }
          return [attempts.has(params[0]) ? [attempts.get(params[0])] : []];
        }
        throw new Error("Unexpected test query: " + sql);
      },
      execute: async (sql, params) => {
        writes.push([sql, params]);
        if (sql.includes("consumed_messages <")) {
          if (used(params[0]) >= params[2]) return [{ affectedRows: 0 }];
          usage.set(params[0],used(params[0])+1);
        } else if (sql.includes("INSERT INTO whatsapp_message_attempts")) {
          attempts.set(params[0], { attempt_id: params[0], business_id: params[1], month_start: params[2],
            message_type: params[3], status: "RESERVED", quota_held: 1, provider_message_id: null });
        } else if (sql.includes("UPDATE whatsapp_message_attempts")) {
          const a = attempts.get(params[3]);
          a.status = params[0];
          a.quota_held = Number(params[1]);
          a.provider_message_id ??= params[2];
        } else if (sql.includes("consumed_messages=consumed_messages-1")) {
          usage.set(params[0],used(params[0])-1);
        } else if (sql.includes("consumed_messages=consumed_messages+1")) {
          usage.set(params[0],used(params[0])+1);
        } else if (sql.includes("UPDATE appointment_reminders SET status='SENDING',")) {
          if (claimed.has(params[2])) return [{ affectedRows: 0 }];
          claimed.add(params[2]);
        } else if (sql.includes("UPDATE appointment_reminders SET status='CANCELLED'")) {
          cancelled.add(params[0]);
        }
        return [{ affectedRows: 1 }];
      },
    };
  });
  mock.method(pool, "execute", async (...args) => {
    writes.push(args);
  });
  mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push([url, JSON.parse(opts.body), committed]);
    if (!code) throw Error("timeout");
    return Response.json(
      code === 200
        ? { messages: [{ id: calls.length===1?"wamid.test":"wamid.test."+calls.length }] }
        : { error: { code: 123 } },
      { status: code },
    );
  });
  return { calls, writes, attempts, used: (business=5) => used(business), cancelled };
}
test("authorization and release gate precede claims", async () => {
  const { writes } = setup();
  assert.equal((await run(request("bad"))).status, 401);
  process.env.WHATSAPP_SEND_ENABLED = "false";
  try {
    assert.equal((await run(request())).status, 503);
  } finally {
    process.env.WHATSAPP_SEND_ENABLED = "true";
  }
  assert.equal(writes.length, 0);
});
for (const opts of [{ consent: false }, { phone: "12345678" }, { count: 3 }]) {
  test("skip " + JSON.stringify(opts), async () => {
    const { calls, writes } = setup(opts);
    assert.equal((await run(request())).status, 200);
    assert.equal(calls.length, 0);
    assert.match(writes[0][0], /CANCELLED/);
  });
}
test("one winning claim, committed before sending, five ordered parameters", async () => {
  const { calls, writes } = setup();
  await Promise.all([run(request()), run(request())]);
  assert.equal(calls.length, 1);
  const [url, body, committed] = calls[0];
  assert.ok(committed);
  assert.equal(url, "https://graph.facebook.com/v23.0/456/messages");
  assert.equal(body.to, "12025550101");
  assert.equal(body.template.name, "appointment_reminder");
  assert.equal(body.template.language.code, "en");
  assert.deepEqual(
    body.template.components[0].parameters.map((x) => x.text),
    ["Sam", "Studio", "Cut", "30 December 2026", "3:00 PM"],
  );
  const finish = writes.find(([sql]) => sql.includes("UPDATE appointment_reminders SET provider_message_id=?"));
  assert.deepEqual(finish[1], ["wamid.test", body.biz_opaque_callback_data]);
  assert.ok(writes.some(([sql, params]) => sql.includes("UPDATE whatsapp_message_attempts") && params[0] === "ACCEPTED"));
});
for (const [code, count, expected] of [
  [429, 0, 5],
  [429, 1, 15],
  [429, 2, "FAILED"],
  [400, 0, "FAILED"],
  [500, 0, "SENDING"],
  [0, 0, "SENDING"],
]) {
  test("outcome " + [code, count], async () => {
    const { writes } = setup({ code, count });
    assert.equal((await run(request())).status, 200);
    const outcome = writes.find(([sql]) => sql.includes("UPDATE appointment_reminders SET status='PENDING',scheduled_at=") || sql.includes("UPDATE appointment_reminders SET status=?,last_error=?"));
    assert.equal(outcome[1][0], expected);
    const ledger = writes.find(([sql]) => sql.includes("UPDATE whatsapp_message_attempts"));
    assert.equal(ledger[1][1], code === 500 || code === 0);
  });
}
function callback(sender = "456", tamper = false, statuses = ["sent", "delivered", "read", "failed"]) {
  const raw = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "123",
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: sender },
              messages: [{ from: "12025550101", text: { body: "STOP" } }],
              statuses: statuses.map(
                (status) => ({
                  status,
                  id: "wamid.test",
                  biz_opaque_callback_data: "attempt",
                }),
              ),
            },
          },
        ],
      },
    ],
  });
  const sig = createHmac("sha256", process.env.WHATSAPP_APP_SECRET)
    .update(raw)
    .digest("hex");
  return new Request("https://example.invalid", {
    method: "POST",
    headers: { "x-hub-signature-256": "sha256=" + sig },
    body: raw + (tamper ? " " : ""),
  });
}
test("challenge, signature, sender filter, opt-out and delivery transitions", async () => {
  const { writes } = setup();
  const url =
    "https://example.invalid?hub.mode=subscribe&hub.challenge=42&hub.verify_token=";
  assert.equal((await GET(new Request(url + "bad"))).status, 403);
  assert.equal(
    await (
      await GET(new Request(url + process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN))
    ).text(),
    "42",
  );
  assert.equal((await receive(callback("456", true))).status, 401);
  await receive(callback("other"));
  assert.equal(writes.length, 0);
  assert.equal((await receive(callback())).status, 200);
  assert.match(writes[0][0], /whatsapp_reminder_consent SET revoked_at=NOW/);
  assert.match(writes[1][0], /whatsapp_confirmation_consent SET revoked_at=NOW/);
  assert.deepEqual(
    writes.slice(2).map((w) => w[1][4]),
    ["SENT", "DELIVERED", "READ", "FAILED"],
  );
  assert.equal(writes[4][1][3], true);
  assert.equal(writes[5][1][1], false);
});


test("monthly allowance exhausted: no API send or attempt is created", async () => {
  const { calls, attempts, used } = setup({ limit: 2, alreadyUsed: 2 });
  const response = await run(request());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).quotaLimited, 1);
  assert.equal(calls.length, 0);
  assert.equal(attempts.size, 0);
  assert.equal(used(), 2);
});

test("accepted message keeps a reserved credit", async () => {
  const first = setup({ limit: 1 });
  assert.equal((await run(request())).status, 200);
  assert.equal(first.used(), 1);
  assert.equal([...first.attempts.values()][0].status, "ACCEPTED");
});

test("allowance inputs and monotone provider status", () => {
  for (const bad of [-1, 1.5, "", null, true, "1e2", 1000001]) assert.equal(parseWhatsAppAllowance(bad), null);
  assert.equal(parseWhatsAppAllowance("500"), 500);
  assert.equal(parseWhatsAppAllowance(0), 0);
  assert.equal(nextWhatsAppAttemptState("RESERVED", "UNKNOWN", "api"), "UNKNOWN");
  assert.equal(nextWhatsAppAttemptState("ACCEPTED", "FAILED", "webhook"), "FAILED");
  assert.equal(nextWhatsAppAttemptState("FAILED", "READ", "webhook"), "READ");
  assert.equal(nextWhatsAppAttemptState("READ", "FAILED", "webhook"), "READ");
  assert.equal(nextWhatsAppAttemptState("SENT", "ACCEPTED", "api"), "SENT");
  assert.equal(holdsWhatsAppCredit("UNKNOWN"), true);
  assert.equal(holdsWhatsAppCredit("FAILED"), false);
});

test("signed failure, replay and late positive evidence reconcile a credit exactly once", async () => {
  const fixture = setup({ limit: 1 });
  assert.equal((await run(request())).status, 200);
  assert.equal(fixture.used(), 1);
  for (const state of ["failed", "failed", "sent"]) {
    assert.equal((await receive(callback("456", false, [state]))).status, 200);
    assert.equal(fixture.used(), 0);
  }
  for (const state of ["delivered", "read", "failed", "delivered"]) {
    assert.equal((await receive(callback("456", false, [state]))).status, 200);
    assert.equal(fixture.used(), 1);
  }
  assert.equal([...fixture.attempts.values()][0].status, "READ");
});

test("confirmation uses its separately approved template and exact five ordered fields; concurrent cron claims send only once", async()=>{
  const f=setup({jobs:[{id:"1",type:"CONFIRMATION"}]});
  for(const r of await Promise.all([run(request()),run(request())])) assert.equal(r.status,200);
  assert.equal(f.calls.length,1);
  const body=f.calls[0][1];
  assert.equal(body.template.name,"appointment_confirmation");
  assert.equal(body.template.language.code,"en_US");
  assert.deepEqual(body.template.components[0].parameters.map(p=>p.text),["Sam","Studio","Cut","30 December 2026","3:00 PM"]);
  assert.equal([...f.attempts.values()][0].message_type,"CONFIRMATION");
  assert.equal(f.used(),1);
});
test("unapproved confirmation does not send or starve an approved reminder; the reverse is independent",async()=>{
  for(const disabled of ["WHATSAPP_CONFIRMATION_TEMPLATE_APPROVED","WHATSAPP_TEMPLATE_APPROVED"]){
    const f=setup({jobs:[{id:"1",type:"CONFIRMATION"},{id:"2",type:"REMINDER"}]});
    process.env[disabled]="false";
    try {
      assert.equal((await run(request())).status,200);
      assert.equal(f.calls.length,1);
      assert.equal(f.calls[0][1].template.name,disabled.includes("CONFIRMATION")?"appointment_reminder":"appointment_confirmation");
      assert.equal(f.cancelled.size,0);
    } finally {process.env[disabled]="true";mock.restoreAll();}
  }
});
for(const [reminders,confirmations] of [[false,false],[true,false],[false,true],[true,true]]){
  test(`per-business switches: reminders=${reminders}, confirmations=${confirmations}`,async()=>{
    const f=setup({jobs:[{id:"1",type:"REMINDER",enabled:reminders},{id:"2",type:"CONFIRMATION",enabled:confirmations}]});
    assert.equal((await run(request())).status,200);
    const expected=[...(reminders?["appointment_reminder"]:[]),...(confirmations?["appointment_confirmation"]:[])];
    assert.deepEqual(f.calls.map(c=>c[1].template.name),expected);
    assert.equal(f.used(),expected.length);
    assert.equal(f.cancelled.size,2-expected.length);
  });
}
test("expired confirmations, previously disabled jobs, cancelled appointments and missing separate confirmation consent are never sent",async()=>{
  const f=setup({jobs:[
    {id:"1",type:"CONFIRMATION",expired:true},
    {id:"2",type:"CONFIRMATION",stale:true},
    {id:"3",type:"CONFIRMATION",cancelled:true},
    {id:"4",type:"CONFIRMATION",consent:false},
    {id:"5",type:"REMINDER",consent:true},
    {id:"6",type:"REMINDER",stale:true}
  ]});
  assert.equal((await run(request())).status,200);
  assert.deepEqual(f.calls.map(c=>c[1].template.name),["appointment_reminder"]);
  assert.equal(f.used(),1);
  assert.equal(f.cancelled.size,5);
});
test("one shared credit across confirmation and reminder cannot be exceeded or affect another business",async()=>{
  const f=setup({limit:1,jobs:[
    {id:"1",type:"CONFIRMATION"},{id:"2",type:"REMINDER"},
    {id:"3",type:"CONFIRMATION",business:9,customer:18}
  ]});
  const r=await run(request());assert.equal(r.status,200);
  assert.equal((await r.json()).quotaLimited,1);
  assert.equal(f.calls.length,2);
  assert.equal(f.used(5),1);
  assert.equal(f.used(9),1);
  assert.deepEqual([...f.attempts.values()].map(a=>[a.business_id,a.message_type]),[[5,"CONFIRMATION"],[9,"CONFIRMATION"]]);
});
test("confirmation accepted, webhook replay and failure share the exact same accounting",async()=>{
  const f=setup({limit:1,jobs:[{id:"1",type:"CONFIRMATION"}]});
  assert.equal((await run(request())).status,200);
  assert.equal(f.used(),1);
  for(const state of ["failed","failed","read","failed","delivered"]){
    assert.equal((await receive(callback("456",false,[state]))).status,200);
  }
  assert.equal(f.used(),1);
  const attempt=[...f.attempts.values()][0];
  assert.equal(attempt.message_type,"CONFIRMATION");
  assert.equal(attempt.status,"READ");
});
