import { NextResponse } from "next/server";

import { getAuthUser, requireActiveUser, requireOwner } from "@/lib/auth";

import { sendWhatsAppTemplate } from "@/lib/whatsapp";

export async function POST(request: Request) {
  try {
    const auth = await getAuthUser(request);

    await requireActiveUser(auth);
    requireOwner(auth);

    const recipient = process.env.WHATSAPP_TEST_RECIPIENT;

    if (!recipient) {
      return NextResponse.json(
        { message: "Test recipient is not configured" },
        { status: 500 },
      );
    }

    const result = await sendWhatsAppTemplate(
      recipient,
      "hello_world",
      [],
      "en_US",
    );

    return NextResponse.json({
      message: "WhatsApp test message accepted",
      messageId: result.messageId,
    });
  } catch (error) {
    console.error("WHATSAPP TEST ERROR:", error);

    return NextResponse.json(
      { message: "Failed to send WhatsApp test message" },
      { status: 500 },
    );
  }
}
