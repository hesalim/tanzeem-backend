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
    assert.equal(process.env.DB_NAME, "tanzeem_whatsapp_test");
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
      return Response.json({ messages: [{ id: "wamid.test" }] });
    });
    const { default: db } = await import("../lib/db.ts");
    const pool = db.default ?? db;
    t.after(() => pool.end());
    const { POST } = await import("../app/api/reminders/route.ts");
    const { POST: hook } =
      await import("../app/api/webhooks/whatsapp/route.ts");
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
      "ALTER TABLE businesses MODIFY id BIGINT NOT NULL, ADD PRIMARY KEY(id)",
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
    const sql = await readFile(
      new URL("../database/migrations/20261228_whatsapp.sql", import.meta.url),
      "utf8",
    );
    for (const statement of sql.split(";").filter((s) => s.trim()))
      await pool.query(statement);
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
      (await pool.query("SELECT * FROM appointment_reminders"))[0][0];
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
    for (const status of ["read", "failed", "sent", "delivered"]) {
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
                  statuses: [{ id: "wamid.test", status }],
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
    }
    const result = await get();
    assert.equal(result.status, "READ");
    assert.ok(result.read_at && result.delivered_at);
  },
);
