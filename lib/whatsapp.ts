export type WhatsAppResult = {
  messageId: string;
};

export class WhatsAppSendError extends Error {
  constructor(
    message: string,
    public readonly outcome: "REJECTED" | "UNKNOWN",
    public readonly retryable: boolean,
    public readonly httpStatus?: number,
    public readonly metaCode?: number,
  ) {
    super(message);
    this.name = "WhatsAppSendError";
  }
}

export async function sendWhatsAppTemplate(
  recipient: string,
  templateName: string,
  bodyParameters: string[],
  languageCode = "en_US",
): Promise<WhatsAppResult> {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const apiVersion = process.env.WHATSAPP_API_VERSION;

  if (!phoneNumberId || !accessToken || !apiVersion) {
    throw new WhatsAppSendError(
      "WhatsApp credentials are not configured",
      "REJECTED",
      false,
    );
  }

  const phone = recipient.replace(/\D/g, "");

  if (!/^\d{8,15}$/.test(phone)) {
    throw new WhatsAppSendError(
      "Invalid recipient phone number",
      "REJECTED",
      false,
    );
  }

  let response: Response;

  try {
    response = await fetch(
      `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: phone,
          type: "template",
          template: {
            name: templateName,
            language: {
              code: languageCode,
            },
            components: [
              {
                type: "body",
                parameters: bodyParameters.map((value) => ({
                  type: "text",
                  text: value,
                })),
              },
            ],
          },
        }),
      },
    );
  } catch (error) {
    throw new WhatsAppSendError(
      error instanceof Error ? error.message : "WhatsApp network error",
      "UNKNOWN",
      false,
    );
  }

  let data: any;

  try {
    data = await response.json();
  } catch {
    throw new WhatsAppSendError(
      "Could not read WhatsApp API response",
      "UNKNOWN",
      false,
      response.status,
    );
  }

  if (!response.ok) {
    const metaCode = data.error?.code;

    const message = data.error?.message ?? "WhatsApp message request failed";

    console.error("WhatsApp API error:", data);

    if (response.status === 429) {
      throw new WhatsAppSendError(
        message,
        "REJECTED",
        true,
        response.status,
        metaCode,
      );
    }

    if (response.status >= 500) {
      throw new WhatsAppSendError(
        message,
        "UNKNOWN",
        false,
        response.status,
        metaCode,
      );
    }

    throw new WhatsAppSendError(
      message,
      "REJECTED",
      false,
      response.status,
      metaCode,
    );
  }

  const messageId = data.messages?.[0]?.id;

  if (!messageId) {
    throw new WhatsAppSendError(
      "WhatsApp returned no message ID",
      "UNKNOWN",
      false,
      response.status,
    );
  }

  return { messageId };
}
