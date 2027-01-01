import { NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";

import pool from "@/lib/db";
import { reconcileWhatsAppMessage } from "@/lib/whatsappQuota";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);

  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  const verifyToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;

  if (
    mode === "subscribe" &&
    token &&
    verifyToken &&
    token === verifyToken &&
    challenge
  ) {
    return new Response(challenge, {
      status: 200,
      headers: {
        "Content-Type": "text/plain",
      },
    });
  }

  return NextResponse.json(
    { message: "Webhook verification failed" },
    { status: 403 },
  );
}

export async function POST(request: Request) {
  try {
    const appSecret = process.env.WHATSAPP_APP_SECRET;

    if (
      !appSecret ||
      !process.env.WHATSAPP_PHONE_NUMBER_ID ||
      !process.env.WHATSAPP_BUSINESS_ACCOUNT_ID
    ) {
      console.error("WhatsApp App Secret is not configured");

      return NextResponse.json(
        { message: "Webhook configuration error" },
        { status: 500 },
      );
    }

    // Read the original, unmodified request body.
    const rawBody = Buffer.from(await request.arrayBuffer());

    const signature = request.headers.get("x-hub-signature-256");

    if (!signature || !signature.startsWith("sha256=")) {
      return NextResponse.json(
        { message: "Missing webhook signature" },
        { status: 401 },
      );
    }

    const receivedSignature = signature.substring(7);

    if (!/^[a-fA-F0-9]{64}$/.test(receivedSignature)) {
      return NextResponse.json(
        { message: "Invalid webhook signature" },
        { status: 401 },
      );
    }

    const expectedSignature = createHmac("sha256", appSecret)
      .update(rawBody)
      .digest();

    const receivedBuffer = Buffer.from(receivedSignature, "hex");

    if (
      expectedSignature.length !== receivedBuffer.length ||
      !timingSafeEqual(expectedSignature, receivedBuffer)
    ) {
      return NextResponse.json(
        { message: "Webhook signature verification failed" },
        { status: 401 },
      );
    }

    const body = JSON.parse(rawBody.toString("utf8"));
    if (
      body?.object !== "whatsapp_business_account" ||
      !Array.isArray(body.entry)
    )
      return new Response(null, { status: 400 });
    for (const entry of body.entry) {
      if (entry.id !== process.env.WHATSAPP_BUSINESS_ACCOUNT_ID) continue;
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (
          change.field !== "messages" ||
          value?.metadata?.phone_number_id !==
            process.env.WHATSAPP_PHONE_NUMBER_ID
        )
          continue;
        for (const msg of value.messages ?? []) {
          // A shared sender cannot infer which business an unqualified STOP targets.
          if (
            /^\d{8,15}$/.test(msg.from) &&
            typeof msg.text?.body === "string" &&
            /^(stop|unsubscribe)$/i.test(msg.text.body.trim())
          ) {
            const db = await pool.getConnection();
            try {
              await db.beginTransaction();
              for (const table of ["whatsapp_reminder_consent", "whatsapp_confirmation_consent"]) {
                await db.execute(`UPDATE ${table} SET revoked_at=NOW() WHERE phone=? AND revoked_at IS NULL`, [msg.from]);
              }
              await db.commit();
            } catch(error) {
              await db.rollback();
              throw error;
            } finally {
              db.release();
            }
          }
        }
        for (const update of value.statuses ?? []) {
          const id = update.id;
          if (typeof id !== "string" || !id) continue;
          const state = update.status;
          if (!["sent", "delivered", "read", "failed"].includes(state))
            continue;
          const attempt =
            typeof update.biz_opaque_callback_data === "string"
              ? update.biz_opaque_callback_data
              : null;
          // Positive delivery evidence wins over failures and late 'sent' events.
          const delivered = state === "delivered" || state === "read";
          const target = state.toUpperCase() as "SENT" | "DELIVERED" | "READ" | "FAILED";
          const db = await pool.getConnection();
          try {
            await db.beginTransaction();
            await db.execute(
            `UPDATE appointment_reminders SET
            provider_message_id=?,sent_at=IF(?,COALESCE(sent_at,NOW()),sent_at),
             delivered_at=IF(?,COALESCE(delivered_at,NOW()),delivered_at),
             read_at=IF(?,COALESCE(read_at,NOW()),read_at),
             status=?,last_error=?
             WHERE channel='WHATSAPP' AND (
               (provider_message_id=? AND BINARY provider_message_id=BINARY ?)
               OR (wa_attempt=? AND provider_message_id IS NULL AND status='SENDING')
             ) AND (status IN ('SENDING','SENT') OR (? AND status IN ('FAILED','DELIVERED')))`,
            [
              id,
              state !== "failed",
              delivered,
              state === "read",
              target,
              state === "failed" ? "Meta delivery failed" : null,
              id,
              id,
              attempt,
              delivered,
            ],
            );
            await reconcileWhatsAppMessage(db, id, attempt, target);
            await db.commit();
          } catch (error) {
            await db.rollback();
            throw error;
          } finally {
            db.release();
          }
        }
      }
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return new Response(null, {
      status: error instanceof SyntaxError ? 400 : 500,
    });
  }
}

