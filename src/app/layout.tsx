import type { Metadata, Viewport } from "next";
import { DemoLoginSlot } from "@/components/dev/demo-login-slot";
import { Providers } from "@/components/providers";
import { inter } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "YBuy · Rent what you need, from people nearby", template: "%s · YBuy" },
  description:
    "Borrow furniture, tools and weekend gear from verified neighbors. Book instantly or bid live.",
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
};

export const viewport: Viewport = {
  themeColor: "#FAF8F5",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="flex min-h-dvh flex-col">
        <Providers>{children}</Providers>
        <DemoLoginSlot />
      </body>
    </html>
  );
}
