/** Renders the dev profile switcher in development only; production builds compile the branch away. */
export async function DevSwitcherSlot() {
  if (process.env.NODE_ENV === "development" && process.env.ENABLE_DEV_SWITCHER === "1") {
    const { devSwitcherEnabled } = await import("@/lib/dev/switcher-guard");
    if (!devSwitcherEnabled()) return null;
    const { DEV_ACCOUNTS } = await import("@/lib/dev/switch-profile");
    const { DevSwitcher } = await import("./dev-switcher");
    return <DevSwitcher accounts={DEV_ACCOUNTS} />;
  }
  return null;
}
