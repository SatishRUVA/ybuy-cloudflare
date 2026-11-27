"use client";

import { ScanLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import type { HandoffLeg, PinResult, VerifyResult } from "@/lib/handoff/types";
import { HandoffRejected, useHandoffAction } from "@/lib/queries/use-handoff";
import { QrCode, parseQrPayload, qrPayload } from "./qr";

const fmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

function messageOf(error: unknown, fallback: string): string | null {
  if (!error) return null;
  return error instanceof HandoffRejected ? error.message : fallback;
}

/** The receiver shows a 6-digit PIN and a QR code. A new PIN voids the old one. */
export function ShowPin({ bookingId, leg }: { bookingId: string; leg: HandoffLeg }) {
  const action = useHandoffAction(bookingId);
  const [pin, setPin] = useState<PinResult | null>(null);
  const issue = () =>
    action.mutate(
      { scope: "legs", target: leg.id, action: "pin" },
      { onSuccess: (r) => setPin(r as unknown as PinResult) },
    );
  const error = messageOf(action.error, "Couldn't make a PIN. Try again.");
  return (
    <div className="flex flex-col gap-3" data-testid="show-pin">
      {pin ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-body-md text-muted-foreground">Show this to the other person. They enter or scan it.</p>
          <p
            className="font-mono text-display-sm tracking-[0.3em] text-foreground"
            data-testid="pin-code"
            aria-label={`PIN ${pin.pin.split("").join(" ")}`}
          >
            {pin.pin}
          </p>
          <QrCode value={qrPayload(leg.id, pin.pin)} label="QR code with your PIN" />
          <p className="text-body-sm text-muted-foreground">Good until {fmt.format(new Date(pin.expiresAt))}.</p>
        </div>
      ) : null}
      <Button variant={pin ? "secondary" : "primary"} onClick={issue} loading={action.isPending} className="self-start">
        {pin ? "Make a new PIN" : "Show my PIN"}
      </Button>
      {error ? <Banner tone="error" title={error} /> : null}
    </div>
  );
}

type Detector = { detect: (v: HTMLVideoElement) => Promise<Array<{ rawValue: string }>> };
type DetectorCtor = new (opts: { formats: string[] }) => Detector;

/** Camera QR scan with the browser's BarcodeDetector. Offered only where it exists. */
function Scanner({ legId, onPin, onClose }: { legId: string; onPin: (pin: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let stopped = false;
    void (async () => {
      try {
        const Ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
        if (!Ctor) throw new Error("unsupported");
        const detector = new Ctor({ formats: ["qr_code"] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (stopped || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        timer = setInterval(async () => {
          if (!video.current) return;
          const found = await detector.detect(video.current).catch(() => []);
          for (const code of found) {
            const pin = parseQrPayload(code.rawValue, legId);
            if (pin) onPin(pin);
          }
        }, 400);
      } catch {
        setProblem("We couldn't open the camera. Type the PIN instead.");
      }
    })();
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [legId, onPin]);
  return (
    <div className="flex flex-col gap-2">
      {problem ? (
        <p role="alert" className="text-body-md text-destructive">
          {problem}
        </p>
      ) : (
        <video ref={video} muted playsInline className="aspect-square w-full max-w-xs rounded-lg bg-black object-cover" />
      )}
      <Button variant="secondary" onClick={onClose} className="self-start">
        Close camera
      </Button>
    </div>
  );
}

/** The giver types (or scans) the receiver's PIN. A wrong PIN counts against the limit. */
export function EnterPin({ bookingId, leg }: { bookingId: string; leg: HandoffLeg }) {
  const action = useHandoffAction(bookingId);
  const [pin, setPin] = useState("");
  const [scanning, setScanning] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const canScan = typeof window !== "undefined" && "BarcodeDetector" in window;

  const submit = (value: string) => {
    setWrong(null);
    action.mutate(
      { scope: "legs", target: leg.id, action: "verify", body: { pin: value } },
      {
        onSuccess: (r) => {
          const res = r as unknown as VerifyResult;
          if (res.ok) return;
          setScanning(false);
          setPin("");
          setWrong(
            res.error === "pin_locked"
              ? "Too many wrong tries. Ask the other person for a new PIN."
              : `That PIN doesn't match.${res.attemptsLeft !== undefined ? ` ${res.attemptsLeft} ${res.attemptsLeft === 1 ? "try" : "tries"} left.` : ""}`,
          );
        },
      },
    );
  };
  const error = messageOf(action.error, "Couldn't check the PIN. Try again.");
  const valid = /^\d{6}$/.test(pin);
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="enter-pin"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) submit(pin);
      }}
    >
      <FormField label="PIN from the other person" error={wrong ?? undefined} hint="6 digits">
        {(c) => (
          <Input
            {...c}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
            className="font-mono text-title-lg tracking-[0.3em]"
          />
        )}
      </FormField>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={action.isPending} disabled={!valid}>
          Confirm handoff
        </Button>
        {canScan && !scanning ? (
          <Button variant="secondary" onClick={() => setScanning(true)}>
            <ScanLine aria-hidden="true" className="size-5" /> Scan QR
          </Button>
        ) : null}
      </div>
      {scanning ? (
        <Scanner
          legId={leg.id}
          onPin={(p) => {
            setScanning(false);
            setPin(p);
            submit(p);
          }}
          onClose={() => setScanning(false)}
        />
      ) : null}
      {error ? <Banner tone="error" title={error} /> : null}
    </form>
  );
}
