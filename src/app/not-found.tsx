import { SearchX } from "lucide-react";
import Link from "next/link";
import { PageContainer } from "@/components/layout/page-container";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LocationProvider } from "@/lib/location/location-context";

export default function NotFound() {
  return (
    <LocationProvider>
      <SiteHeader />
      <main id="main" className="flex-1">
        <PageContainer className="py-10">
          <EmptyState
            icon={SearchX}
            title="We couldn't find that page"
            description="It may have moved, or it hasn't been built yet."
            action={
              <Button asChild>
                <Link href="/">Back to Explore</Link>
              </Button>
            }
          />
        </PageContainer>
      </main>
      <SiteFooter />
      <MobileBottomNav />
    </LocationProvider>
  );
}
