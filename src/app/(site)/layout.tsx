import { Suspense } from "react";
import { DevSwitcherSlot } from "@/components/dev/dev-switcher-slot";
import { HelpAssistant } from "@/components/help/help-assistant";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { SkipLink } from "@/components/layout/skip-link";
import { LocationProvider } from "@/lib/location/location-context";
import { CustomerMotionProvider } from "@/components/layout/customer-motion-provider";
import { PageTransition } from "@/components/layout/page-transition";

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <LocationProvider>
      <CustomerMotionProvider>
        <SkipLink />
        <SiteHeader devSlot={<DevSwitcherSlot />} />
        <main id="main" tabIndex={-1} className="flex-1 pb-12 focus:outline-none lg:pb-0">
          <PageTransition>{children}</PageTransition>
        </main>
        <SiteFooter />
        <MobileBottomNav />
        <Suspense><HelpAssistant /></Suspense>
      </CustomerMotionProvider>
    </LocationProvider>
  );
}
