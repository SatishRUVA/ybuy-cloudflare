import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Dev profile switcher (POST { email }). The inlined NODE_ENV check lets production builds drop the handler. */
export async function POST(request: Request) {
  if (process.env.NODE_ENV === "development" && process.env.ENABLE_DEV_SWITCHER === "1") {
    const { handleSwitch } = await import("@/lib/dev/switch-profile");
    return handleSwitch(request);
  }
  return new NextResponse(null, { status: 404 });
}
