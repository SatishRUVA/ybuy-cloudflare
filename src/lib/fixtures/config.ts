// TODO-REMOVE: development fixture. Replace with GET /config (docs/api-gaps.md#config).
import type { AppConfig } from "@/lib/api/schemas/config";

export const appConfigFixture: AppConfig = {
  auth: {
    providers: [
      { id: "google", enabled: true },
      { id: "facebook", enabled: false },
      { id: "email", enabled: true },
      { id: "apple", enabled: false },
    ],
    emailResendSeconds: 60,
  },
  legal: { termsVersion: "2026-11", termsUrl: "/legal/terms", privacyUrl: "/legal/privacy" },
  features: { aiListingDraft: false, bidMaxCap: false, bidStartFloor: false },
  avatar: {
    maxInputBytes: 10 * 1024 * 1024,
    minEdgePx: 320,
    outputPx: 512,
    acceptedTypes: ["image/jpeg", "image/png", "image/webp"],
  },
  // Mirrors platform_config: 1–4 photos, each stored photo ≤ 3 MB (after browser compression).
  listing: {
    photos: {
      min: 1,
      max: 4,
      maxBytes: 3 * 1024 * 1024,
      minEdgePx: 320,
      acceptedTypes: ["image/jpeg", "image/png", "image/webp"],
    },
  },
};
