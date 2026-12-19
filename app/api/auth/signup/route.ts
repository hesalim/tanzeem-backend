import { NextResponse } from "next/server";

// Public owner registration is intentionally disabled.
// New owner accounts must be created by the platform administrator.
export async function POST() {
  return NextResponse.json(
    {
      message:
        "Public registration is disabled. Please contact Tanzeem to set up your business account.",
    },
    { status: 403 },
  );
}
