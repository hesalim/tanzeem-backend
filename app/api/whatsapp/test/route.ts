// The legacy test route bypassed the scheduler's consent and approval checks.
export function POST() {
  return new Response(null, { status: 410 });
}
