export function internationalPhone(raw: string) {
  // Flutter sends phone.international. Never infer a country from a local number.
  const number = raw.replace(/[ ().-]/g, "");
  return /^\+[1-9]\d{7,14}$/.test(number) ? number.slice(1) : null;
}

export function senderConfig() {
  const {
    WHATSAPP_PHONE_NUMBER_ID: sender,
    WHATSAPP_ACCESS_TOKEN: token,
    WHATSAPP_API_VERSION: version,
    WHATSAPP_TEMPLATE_LANGUAGE: language,
  } = process.env;
  if (
    process.env.WHATSAPP_SEND_ENABLED !== "true" ||
    process.env.WHATSAPP_TEMPLATE_APPROVED !== "true" ||
    process.env.WHATSAPP_TEST_MODE === "true" ||
    !sender ||
    !/^\d+$/.test(sender) ||
    !token?.trim() ||
    !version ||
    !/^v\d+\.\d+$/.test(version) ||
    !language ||
    !/^en(_[A-Z]{2})?$/.test(language) ||
    !process.env.WHATSAPP_APP_SECRET ||
    !process.env.WHATSAPP_BUSINESS_ACCOUNT_ID
  )
    return null;
  return { sender, token, version, language };
}
export type Result =
  | { kind: "accepted"; id: string }
  | { kind: "unknown" | "retry" | "failed"; reason: string };
export async function sendReminder(
  config: NonNullable<ReturnType<typeof senderConfig>>,
  phone: string,
  attempt: string,
  fields: [string, string, string, string, string],
): Promise<Result> {
  const unknown = {
    kind: "unknown",
    reason: "Outcome unknown. Reconcile with Meta before retrying.",
  } as const;
  try {
    const response = await fetch(
      `https://graph.facebook.com/${config.version}/${config.sender}/messages`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: `Bearer ${config.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: phone,
          type: "template",
          biz_opaque_callback_data: attempt,
          template: {
            name: "appointment_reminder",
            language: { code: config.language },
            components: [
              {
                type: "body",
                parameters: fields.map((text) => ({
                  type: "text",
                  text: text.trim().replace(/\s+/g, " "),
                })),
              },
            ],
          },
        }),
      },
    );
    const data = await response.json();
    if (response.ok) {
      const id = data?.messages?.[0]?.id;
      return typeof id === "string" && id.length > 0
        ? { kind: "accepted", id }
        : unknown;
    }
    if (response.status >= 500 || response.status === 408 || !data?.error)
      return unknown;
    const code = Number(data.error.code);
    return {
      kind:
        response.status === 429 || [130429, 131056].includes(code)
          ? "retry"
          : "failed",
      reason: `HTTP ${response.status} Meta ${code || "error"}`,
    };
  } catch {
    return unknown;
  }
}
