import crypto from "node:crypto";

const appSecret = process.env.WHATSAPP_APP_SECRET;
const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;

const messageId = "wamid.HBgKOTYxMzYyMTI5MRUCABEYEjJBQTRGNkI2ODQ0QzQ0RjQ1QQA=";

if (!appSecret || !phoneNumberId) {
  throw new Error("Missing WhatsApp environment variables");
}

const payload = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "2490818848395884",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: {
              phone_number_id: phoneNumberId,
            },
            statuses: [
              {
                id: messageId,
                status: "delivered",
                timestamp: String(Math.floor(Date.now() / 1000)),
                recipient_id: "9613621291",
              },
            ],
          },
        },
      ],
    },
  ],
};

const rawBody = JSON.stringify(payload);

const signature =
  "sha256=" +
  crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");

const response = await fetch("http://localhost:3000/api/webhooks/whatsapp", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Hub-Signature-256": signature,
  },
  body: rawBody,
});

console.log("HTTP Status:", response.status);
console.log("Response:", await response.text());
