import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/** Demo mode only (`pnpm demo`). Inlined env checks let production builds drop the handler. */
export async function GET(request: NextRequest) {
  if (process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_DEMO_MODE === "1") {
    const { handleDemoLogin } = await import("@/lib/dev/demo-login");
    return handleDemoLogin(request);
  }
  return new NextResponse(null, { status: 404 });
}
