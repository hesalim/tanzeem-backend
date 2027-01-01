import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { BookingError } from "@/lib/booking/errors";

export const QUESTION_TYPES = ["SHORT_TEXT", "LONG_TEXT", "SINGLE_CHOICE", "MULTI_CHOICE", "YES_NO"] as const;
export type QuestionType = typeof QUESTION_TYPES[number];
export type BookingQuestion = {
  id: string;
  label: string;
  type: QuestionType;
  required: boolean;
  options: string[];
  serviceIds: number[];
};
export type AnswerValue = string | string[] | boolean;
export type BookingAnswer = {
  questionId: string;
  label: string;
  type: QuestionType;
  value: AnswerValue;
};
export type BookingForm = { enabled: boolean; version: number; questions: BookingQuestion[] };
export const MAX_QUESTIONS = 20;

function fail(message: string): never {
  throw new BookingError("INVALID_BOOKING_ANSWERS", message, 400);
}
function record(value: unknown): value is Record<string,unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
export function jsonArray<T>(value: unknown): T[] {
  if (value == null) return [];
  const decoded = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(decoded)) throw new Error("Invalid stored booking form");
  return decoded as T[];
}
export function formFromRow(row: {booking_questions_enabled: unknown; booking_questions_version: unknown; booking_questions: unknown}): BookingForm {
  return {
    enabled: Boolean(Number(row.booking_questions_enabled)),
    version: Number(row.booking_questions_version),
    questions: jsonArray<BookingQuestion>(row.booking_questions),
  };
}

export function normalizeQuestions(input: unknown, existing: BookingQuestion[], ownedServices: Set<number>): BookingQuestion[] {
  if (!Array.isArray(input) || input.length > MAX_QUESTIONS) fail("You can add up to 20 booking questions.");
  const existingIds = new Set(existing.map(q=>q.id));
  const used = new Set<string>();
  return input.map(raw => {
    if (!record(raw)) fail("Invalid question.");
    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    if (!label || label.length > 200) fail("Each question must have 1–200 characters.");
    if (typeof raw.type !== "string" || !QUESTION_TYPES.includes(raw.type as QuestionType)) fail("Choose a valid answer type.");
    const type = raw.type as QuestionType;
    if (typeof raw.required !== "boolean") fail("Choose whether each question is required.");
    const id = raw.id == null ? randomUUID() : raw.id;
    if (typeof id !== "string" || (raw.id != null && !existingIds.has(id)) || used.has(id)) fail("Invalid or duplicate question ID. Reload the form.");
    used.add(id);
    if (!Array.isArray(raw.serviceIds) || raw.serviceIds.length > 100 ||
      raw.serviceIds.some(s => typeof s !== "number" || !Number.isSafeInteger(s) || !ownedServices.has(s))) fail("Choose services belonging to your business.");
    const serviceIds = [...new Set(raw.serviceIds as number[])];
    let options: string[] = [];
    if (type === "SINGLE_CHOICE" || type === "MULTI_CHOICE") {
      if (!Array.isArray(raw.options) || raw.options.length < 2 || raw.options.length > 10 ||
        raw.options.some(o=>typeof o !== "string" || !o.trim() || o.trim().length > 100)) fail("Choice questions need 2–10 options, each 1–100 characters.");
      options = (raw.options as string[]).map(o=>o.trim());
      if (new Set(options.map(s=>s.toLowerCase())).size !== options.length) fail("Choice options must be different.");
    }
    return {id,label,type,required:raw.required,options,serviceIds};
  });
}

export function applicableQuestions(form: BookingForm, serviceId: number): BookingQuestion[] {
  if (!form.enabled) return [];
  return form.questions.filter(q=>q.serviceIds.length === 0 || q.serviceIds.includes(serviceId));
}

export function validateBookingAnswers(form: BookingForm, serviceId: number, version: unknown, rawAnswers: unknown): BookingAnswer[] {
  const questions = applicableQuestions(form,serviceId);
  const input = rawAnswers === undefined ? {} : rawAnswers;
  if (!record(input)) fail("Invalid booking answers.");
  const keys = Object.keys(input);
  // Legacy clients stay compatible until a business actually configures questions.
  // Changed/disabled forms cannot silently discard previously entered answers.
  if ((questions.length > 0 || keys.length > 0 || version !== undefined) && version !== form.version) {
    throw new BookingError("BOOKING_FORM_CHANGED","Booking questions have changed. Reload the questions and review your answers.",409);
  }
  const byId = new Map(questions.map(q=>[q.id,q]));
  if (keys.length > MAX_QUESTIONS || keys.some(k=>!byId.has(k))) fail("An answer does not belong to this booking form.");
  const result: BookingAnswer[] = [];
  for (const q of questions) {
    const raw = input[q.id];
    const empty = raw == null || raw === "" || (typeof raw === "string" && !raw.trim()) || (Array.isArray(raw) && raw.length === 0);
    if (empty) {
      if (q.required) fail("Required question: "+q.label);
      continue;
    }
    let value: AnswerValue;
    if (q.type === "SHORT_TEXT" || q.type === "LONG_TEXT") {
      if (typeof raw !== "string" || raw.trim().length > (q.type === "SHORT_TEXT" ? 250 : 2000)) fail("Invalid answer for: "+q.label);
      value = raw.trim();
    } else if (q.type === "YES_NO") {
      if (typeof raw !== "boolean") fail("Choose Yes or No for: "+q.label);
      value = raw;
    } else if (q.type === "SINGLE_CHOICE") {
      if (typeof raw !== "string" || !q.options.includes(raw)) fail("Choose a valid option for: "+q.label);
      value = raw;
    } else {
      if (!Array.isArray(raw) || raw.length > q.options.length || raw.some(v=>typeof v !== "string" || !q.options.includes(v)) || new Set(raw).size !== raw.length) fail("Choose valid options for: "+q.label);
      value = raw as string[];
    }
    result.push({questionId:q.id,label:q.label,type:q.type,value});
  }
  return result;
}

export async function lockBookingForm(connection: PoolConnection,businessId: number): Promise<BookingForm> {
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT booking_questions_enabled, booking_questions_version, booking_questions FROM businesses WHERE id=? AND is_active=TRUE AND (subscription_expires_at IS NULL OR subscription_expires_at>NOW()) FOR UPDATE", [businessId],
  );
  if (!rows.length) throw new BookingError("BUSINESS_NOT_AVAILABLE","Business is not available",404);
  return formFromRow(rows[0] as unknown as Parameters<typeof formFromRow>[0]);
}
