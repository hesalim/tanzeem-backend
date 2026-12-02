import { NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";

import pool from "@/lib/db";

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

    if (!appSecret) {
      console.error("WhatsApp App Secret is not configured");

      return NextResponse.json(
        { message: "Webhook configuration error" },
        { status: 500 },
      );
    }

    // Read the original, unmodified request body.
    const rawBody = await request.text();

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

    const body = JSON.parse(rawBody);

    if (body.object !== "whatsapp_business_account") {
      return NextResponse.json(
        { message: "Unsupported webhook object" },
        { status: 404 },
      );
    }

    const configuredPhoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;

    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (change.field !== "messages") continue;

        const value = change.value;

        // Only accept notifications for our configured sender.
        if (
          String(value.metadata?.phone_number_id) !==
          String(configuredPhoneNumberId)
        ) {
          continue;
        }

        for (const statusUpdate of value.statuses ?? []) {
          const messageId = statusUpdate.id;
          const status = statusUpdate.status;

          if (!messageId) continue;

          if (status === "delivered") {
            await pool.execute(
              `
              UPDATE appointment_reminders
              SET
                status = 'DELIVERED',
                delivered_at = COALESCE(delivered_at, NOW())
              WHERE provider_message_id = ?
                AND channel = 'WHATSAPP'
                AND status IN ('SENT', 'DELIVERED')
              `,
              [messageId],
            );

            console.log("WhatsApp message delivered:", messageId);
          }

          if (status === "failed") {
            const errorDetails = (statusUpdate.errors ?? [])
              .map((error: any) =>
                [error.code, error.title, error.message]
                  .filter(Boolean)
                  .join(": "),
              )
              .join("; ");

            await pool.execute(
              `
              UPDATE appointment_reminders
              SET
                status = 'FAILED',
                last_error = ?
              WHERE provider_message_id = ?
                AND channel = 'WHATSAPP'
                AND status IN ('SENT', 'FAILED')
              `,
              [errorDetails || "WhatsApp delivery failed", messageId],
            );

            console.log("WhatsApp message failed:", messageId);
          }

          // READ events are intentionally ignored for now.
        }
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("WHATSAPP WEBHOOK ERROR:", error);

    return NextResponse.json(
      { message: "Webhook processing failed" },
      { status: 500 },
    );
  }
}
