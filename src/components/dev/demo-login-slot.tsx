/** Renders the demo login panel in demo mode only; production builds compile the branch away. */
export async function DemoLoginSlot() {
  if (process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_DEMO_MODE === "1") {
    const { DemoLoginPanel } = await import("./demo-login-panel");
    return <DemoLoginPanel />;
  }
  return null;
}
