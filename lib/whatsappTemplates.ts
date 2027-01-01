// The name and ordered parameters are part of the Meta template contract.
export const WHATSAPP_CONFIRMATION_TEMPLATE = "appointment_confirmation";
export const WHATSAPP_CONFIRMATION_BODY = [
  "Hello {{1}},",
  "",
  "Your appointment at {{2}} is confirmed.",
  "",
  "Service: {{3}}",
  "Date: {{4}}",
  "Time: {{5}}",
  "",
  "To change or cancel your appointment, please contact the business.",
].join("\n");
export const WHATSAPP_CONFIRMATION_SAMPLES = [
  "Sam", "Studio Belle", "Haircut", "15 January 2027", "3:00 PM",
];
