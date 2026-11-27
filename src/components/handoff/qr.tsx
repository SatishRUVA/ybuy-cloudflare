"use client";

import qrcode from "qrcode-generator";
import { useMemo } from "react";

/** What the QR carries: the leg and the PIN, so the giver's scan fills and checks the PIN. */
export const qrPayload = (legId: string, pin: string) => `ybuy-handoff:${legId}:${pin}`;

export function parseQrPayload(text: string, legId: string): string | null {
  const m = /^ybuy-handoff:([0-9a-f-]{36}):(\d{6})$/.exec(text.trim());
  return m && m[1] === legId ? (m[2] ?? null) : null;
}

/** Inline SVG QR code (no image request, works offline). */
export function QrCode({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { size: n + 8, path: d };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="size-44 rounded-lg bg-white"
    >
      <path d={path} fill="#000" />
    </svg>
  );
}
