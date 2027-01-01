import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHmac, randomUUID } from "node:crypto";

// Only an empty disposable local schema. No DROP, TRUNCATE or external traffic.
test(
  "MySQL 8 migration, scheduling, concurrent send and webhook replay",
  { skip: process.env.WA_MYSQL_TEST !== "1" },
  async (t) => {
    assert.equal(process.env.DB_HOST, "127.0.0.1");
    assert.equal(process.env.DB_NAME, "tanzeem_whatsapp_quota_test");
    const secret = randomUUID();
    Object.assign(process.env, {
      WHATSAPP_ACCESS_TOKEN: randomUUID(),
      WHATSAPP_APP_SECRET: randomUUID(),
      WHATSAPP_PHONE_NUMBER_ID: "456",
      WHATSAPP_BUSINESS_ACCOUNT_ID: "123",
      WHATSAPP_TEMPLATE_APPROVED: "true",
      WHATSAPP_SEND_ENABLED: "true",
      WHATSAPP_TEST_MODE: "false",
      WHATSAPP_TEMPLATE_LANGUAGE: "en",
      WHATSAPP_API_VERSION: "v23.0",
      REMINDER_CRON_SECRET: secret,
    });
    let sends = 0;
    t.mock.method(globalThis, "fetch", async () => {
      sends++;
      return Response.json({ messages: [{ id: sends === 1 ? "wamid.test" : "wamid.test." + sends, message_status: "held_for_quality_assessment" }] });
    });
    const { default: db } = await import("../lib/db.ts");
    const pool = db.default ?? db;
    t.after(() => pool.end());
    const { POST } = await import("../app/api/reminders/route.ts");
    const { POST: hook } =
      await import("../app/api/webhooks/whatsapp/route.ts");
    const { reserveWhatsAppMessage } = await import("../lib/whatsappQuota.ts");
    const { insertWhatsAppReminder, rescheduleWhatsAppReminder } =
      await import("../lib/booking/reminders.ts");
    assert.equal((await pool.query("SHOW TABLES"))[0].length, 0);
    for (const query of [
      "CREATE TABLE customers AS SELECT 1 id,2 business_id,1 is_active,'Sam' first_name,'+12025550101' phone",
      "CREATE TABLE appointments AS SELECT 3 id,2 business_id,1 customer_id,'CONFIRMED' status,DATE_ADD(NOW(),INTERVAL 3 DAY) start_at",
      "CREATE TABLE businesses AS SELECT 2 id,'Studio' name,1 is_active",
      "CREATE TABLE appointment_services AS SELECT 3 appointment_id,4 service_id",
      "CREATE TABLE services AS SELECT 4 id,2 business_id,'Cut' name",
      "ALTER TABLE appointments MODIFY id BIGINT NOT NULL, ADD PRIMARY KEY(id)",
      "ALTER TABLE businesses MODIFY id BIGINT NOT NULL, ADD PRIMARY KEY(id), ADD COLUMN subscription_expires_at DATETIME NULL",
      `CREATE TABLE appointment_reminders (
        id BIGINT PRIMARY KEY AUTO_INCREMENT,
        appointment_id BIGINT NOT NULL, business_id BIGINT NOT NULL,
        channel ENUM('WHATSAPP') NOT NULL DEFAULT 'WHATSAPP',
        scheduled_at DATETIME NOT NULL,
        status ENUM('PENDING','SENDING','SENT','DELIVERED','READ','FAILED','CANCELLED') NOT NULL DEFAULT 'PENDING',
        attempt_count INT NOT NULL DEFAULT 0,
        provider_message_id VARCHAR(255), last_error TEXT,
        sent_at DATETIME, delivered_at DATETIME, read_at DATETIME,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_reminder_due(status,scheduled_at),
        KEY idx_reminder_appointment(appointment_id),
        KEY fk_reminder_business(business_id),
        CONSTRAINT fk_reminder_appointment FOREIGN KEY(appointment_id) REFERENCES appointments(id),
        CONSTRAINT fk_reminder_business FOREIGN KEY(business_id) REFERENCES businesses(id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
    ])
      await pool.query(query);
    for (const migration of ["20261228_whatsapp.sql", "20270101_whatsapp_quota.sql"]) {
      const sql = await readFile(new URL("../database/migrations/" + migration, import.meta.url), "utf8");
      for (const statement of sql.split(";").filter(s => s.trim())) await pool.query(statement);
    }
    await pool.query("UPDATE businesses SET whatsapp_monthly_limit=1 WHERE id=2");
    await pool.query(
      "INSERT INTO whatsapp_reminder_consent VALUES(2,1,'12025550101',NOW(),'synthetic',NULL)",
    );
    const booking = {
      appointmentId: 3,
      businessId: 2,
      date: "2099-01-02",
      startMinutes: 600,
    };
    await insertWhatsAppReminder(pool, booking);
    const get = async () =>
      (await pool.query("SELECT * FROM appointment_reminders WHERE appointment_id=3"))[0][0];
    assert.equal((await get()).scheduled_at, "2099-01-01 10:00:00");
    await rescheduleWhatsAppReminder(pool, { ...booking, date: "2000-01-01" });
    assert.equal((await get()).status, "CANCELLED");
    await rescheduleWhatsAppReminder(pool, booking);
    await pool.query("UPDATE appointment_reminders SET scheduled_at=NOW()");
    const run = () =>
      POST(
        new Request("https://example.invalid", {
          method: "POST",
          headers: { "x-cron-secret": secret },
        }),
      );
    for (const r of await Promise.all([run(), run()]))
      assert.equal(r.status, 200);
    assert.equal(sends, 1);
    assert.equal((await get()).status, "SENDING");
    assert.equal((await get()).sent_at, null);
    assert.equal((await get()).provider_message_id, "wamid.test");
    const readUsage = async (id=2) =>
      (await pool.query("SELECT * FROM whatsapp_usage_months WHERE business_id=? AND month_start=DATE_FORMAT(UTC_DATE(),'%Y-%m-01')", [id]))[0][0];
    const readAttempt = async id =>
      (await pool.query("SELECT * FROM whatsapp_message_attempts WHERE provider_message_id=?", [id]))[0][0];
    assert.equal(Number((await readUsage()).consumed_messages), 1);
    assert.equal((await readAttempt("wamid.test")).status, "ACCEPTED");
    const callback = async (status, id="wamid.test") => {
      const body = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "123",
            changes: [
              {
                field: "messages",
                value: {
                  metadata: { phone_number_id: "456" },
                  statuses: [{ id, status }],
                },
              },
            ],
          },
        ],
      });
      const sig = createHmac("sha256", process.env.WHATSAPP_APP_SECRET)
        .update(body)
        .digest("hex");
      assert.equal(
        (
          await hook(
            new Request("https://example.invalid", {
              method: "POST",
              body,
              headers: { "x-hub-signature-256": "sha256=" + sig },
            }),
          )
        ).status,
        200,
      );
    };
    for (const state of ["read", "failed", "sent", "delivered"]) await callback(state);
    const result = await get();
    assert.equal(result.status, "READ");
    assert.ok(result.read_at && result.delivered_at);
    assert.equal((await readAttempt("wamid.test")).status, "READ");
    assert.equal(Number((await readUsage()).consumed_messages), 1);

    // A different eligible appointment must not bypass the exhausted monthly allowance.
    await pool.query("INSERT INTO appointments (id,business_id,customer_id,status,start_at) VALUES (4,2,1,'CONFIRMED',DATE_ADD(NOW(),INTERVAL 3 DAY))");
    await pool.query("INSERT INTO appointment_services VALUES (4,4)");
    await insertWhatsAppReminder(pool, {...booking, appointmentId:4});
    await pool.query("UPDATE appointment_reminders SET scheduled_at=NOW() WHERE appointment_id=4");
    const blocked = await run();
    assert.equal(blocked.status, 200);
    assert.equal((await blocked.json()).quotaLimited, 1);
    assert.equal(sends, 1);
    const [pending] = await pool.query("SELECT status,attempt_count FROM appointment_reminders WHERE appointment_id=4");
    assert.equal(pending[0].status, "PENDING");
    assert.equal(Number(pending[0].attempt_count), 0);

    // Simulate a top-up; the same previously blocked reminder can now be sent.
    await pool.query("UPDATE whatsapp_usage_months SET topup_messages=topup_messages+1 WHERE business_id=2");
    await pool.query("UPDATE appointment_reminders SET scheduled_at=NOW() WHERE appointment_id=4");
    assert.equal((await run()).status, 200);
    assert.equal(sends, 2);
    assert.equal(Number((await readUsage()).consumed_messages), 2);
    await callback("failed", "wamid.test.2");
    await callback("failed", "wamid.test.2");
    assert.equal(Number((await readUsage()).consumed_messages), 1);
    await callback("delivered", "wamid.test.2");
    assert.equal(Number((await readUsage()).consumed_messages), 2);

    // Future confirmation and reminder jobs share one atomic budget. A different
    // business can still reserve its own credit even if business 2 is exhausted.
    await pool.query("INSERT INTO businesses (id,name,is_active,whatsapp_monthly_limit) VALUES (9,'Other',TRUE,1)");
    await pool.query("INSERT INTO whatsapp_usage_months (business_id, month_start,consumed_messages) VALUES (9,DATE_FORMAT(DATE_SUB(UTC_DATE(),INTERVAL 1 MONTH),'%Y-%m-01'),100)");
    const reserve = async (id, type) => {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const ok = await reserveWhatsAppMessage(conn,id,randomUUID(),type);
        await conn.commit();
        return ok;
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally { conn.release(); }
    };
    assert.equal(await reserve(2,"CONFIRMATION"), false);
    const simultaneous = await Promise.all([reserve(9,"REMINDER"),reserve(9,"CONFIRMATION")]);
    assert.equal(simultaneous.filter(Boolean).length,1);
    assert.equal(Number((await readUsage(9)).consumed_messages),1);
  },
);

