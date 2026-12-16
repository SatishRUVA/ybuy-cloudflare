"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { z } from "zod";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiCall, errorText } from "@/lib/api/call";
import { signInUrl } from "@/lib/auth/redirect";
import { FAQ } from "@/lib/help/faq";
import { isSupportOpen, nextOpening } from "@/lib/help/support-hours";
import { useAppConfig } from "@/lib/queries/use-app-config";
import { useViewer } from "@/lib/queries/use-viewer";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { formatDateTime, formatRange } from "@/lib/time/format";
import { useViewerTimeZone } from "@/lib/time/use-viewer-time-zone";

const CallbackSchema = z.object({
  id: z.uuid(),
  publicCode: z.string().nullable(),
  phoneMasked: z.string(),
  start: z.string(),
  end: z.string(),
  topic: z.string(),
  bookingId: z.uuid().nullable(),
  note: z.string().nullable(),
});
const CallbackStateSchema = z.object({
  phoneMasked: z.string().nullable(),
  current: CallbackSchema.nullable(),
  windows: z.array(z.object({ start: z.string(), end: z.string(), full: z.boolean() })),
});
type CallbackState = z.infer<typeof CallbackStateSchema>;
type Answer = { id: string; q: string; a: string; section: string };
const answers: Answer[] = FAQ.flatMap((section) => section.items.map((item) => ({ ...item, section: section.id })));

/** Callback windows in the viewer's zone, always with its abbreviation (it may be read back on the call). */
function formatWindow(start: string, end: string, timezone: string) {
  return formatRange(start, end, { tz: timezone, showZone: true });
}

function returnPath() {
  const url = new URL(window.location.href);
  url.searchParams.set("help", "callback");
  return `${url.pathname}${url.search}${url.hash}`;
}

export function HelpAssistant() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const resumeCallback = searchParams.get("help") === "callback";
  const viewer = useViewer();
  const config = useAppConfig();
  const viewerTz = useViewerTimeZone();
  const [open, setOpen] = useState(false);
  const otherOverlayOpen = useOtherOverlayOpen(open);
  const [step, setStep] = useState<"start" | "answer" | "contact" | "callback">("start");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [search, setSearch] = useState("");
  const [callback, setCallback] = useState<CallbackState | null>(null);
  const [selected, setSelected] = useState("");
  const [topic, setTopic] = useState("");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bookingCode, setBookingCode] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const bookingId = pathname.match(/^\/bookings\/([0-9a-f-]{36})(?:\/|$)/i)?.[1];
  const signedIn = viewer.data?.status === "signed-in";
  const support = config.data?.support;
  const schedule = support?.schedule;
  const inHours = schedule ? isSupportOpen(now, schedule) : false;
  const opening = schedule ? nextOpening(now, schedule) : null;
  const callbackAvailable = Boolean(support?.callbackEnabled && schedule && Object.values(schedule.hours).some(Boolean));
  const contactHref = `/help${bookingId ? `?booking=${encodeURIComponent(bookingId)}` : ""}#contact`;

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("ybuy:open-help", show);
    return () => window.removeEventListener("ybuy:open-help", show);
  }, []);

  useEffect(() => {
    if (!open) return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, [open]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (resumeCallback) {
      setOpen(true);
      setStep("callback");
      url.searchParams.delete("help");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, [pathname, resumeCallback]);

  useEffect(() => {
    if (!open || !signedIn) return;
    let active = true;
    apiCall<unknown>("/api/support/callback")
      .then((value) => {
        const parsed = CallbackStateSchema.parse(value);
        if (active) setCallback(parsed);
      })
      .catch((cause: unknown) => {
        console.error("[help] callback state failed", cause);
        if (active) setError("Could not load callback details. Try again.");
      });
    return () => { active = false; };
  }, [open, signedIn]);

  useEffect(() => {
    if (!open || !signedIn || !bookingId) return;
    let active = true;
    const db = getSupabaseBrowserClient();
    if (!db) {
      setError("Could not load your booking reference.");
      return;
    }
    void db.from("bookings").select("public_code").eq("id", bookingId).maybeSingle().then(({ data, error: failure }) => {
      if (!active) return;
      if (failure) {
        console.error("[help] booking reference failed", failure.message);
        setError("Could not load your booking reference.");
      } else {
        setBookingCode(typeof data?.public_code === "string" ? data.public_code : null);
      }
    });
    return () => { active = false; };
  }, [bookingId, open, signedIn]);

  async function refresh() {
    setCallback(CallbackStateSchema.parse(await apiCall<unknown>("/api/support/callback")));
  }

  async function saveCallback() {
    setBusy(true);
    setError(null);
    try {
      await apiCall("/api/support/callback", {
        body: {
          start: selected, topic: topic.trim(),
          ...(callback?.current?.bookingId || (!callback?.current && bookingId)
            ? { bookingId: callback?.current?.bookingId ?? bookingId } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(callback?.current ? { ticketId: callback.current.id } : {}),
        },
      });
      await refresh();
      setEditing(false);
      setSelected("");
    } catch (cause) {
      setError(errorText(cause));
      try { await refresh(); } catch (refreshError) { console.error("[help] callback refresh failed", refreshError); }
    } finally {
      setBusy(false);
    }
  }

  async function cancelCallback() {
    if (!callback?.current) return;
    setBusy(true);
    setError(null);
    try {
      await apiCall("/api/support/callback", { method: "DELETE", body: { ticketId: callback.current.id } });
      await refresh();
      setEditing(false);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const chips = bookingId
    ? ["change-dates", "cancel", "pickup-problem", "refund"]
    : /^\/owner\/listings\/(?:new|[^/]+\/edit)(?:\/|$)/.test(pathname)
      ? ["photos", "pricing", "payouts"]
      : ["booking", "payments", "account"];
  const results = search.trim()
    ? answers.filter((item) => `${item.q} ${item.a}`.toLowerCase().includes(search.trim().toLowerCase()))
    : answers.filter((item) => chips.includes(item.id)).sort((a, b) => chips.indexOf(a.id) - chips.indexOf(b.id));
  const profileLink = `/account?section=verification&next=${encodeURIComponent(typeof window === "undefined" ? "/" : returnPath())}#verification-h`;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button data-help-trigger className={`fixed right-4 bottom-[calc(env(safe-area-inset-bottom)+7.5rem)] z-40 rounded-full shadow-raised lg:bottom-5 ${open || otherOverlayOpen ? "invisible" : ""}`}>
          Help
        </Button>
      </DialogTrigger>
      <DialogContent data-help-panel="" title="Help" className="md:top-auto md:right-5 md:bottom-20 md:left-auto md:w-[26rem] md:translate-x-0 md:translate-y-0">
        <div className="space-y-4">
          {error ? <Banner tone="error" title={error} /> : null}
          {config.isError ? <Banner tone="error" title="Support hours are unavailable. You can still send a message." /> : null}
          {step !== "start" ? <Button variant="link" onClick={() => setStep("start")}>Back to topics</Button> : null}
          {step === "start" ? (
            <>
              <h2 className="text-title-md">What do you need help with?</h2>
              <label className="grid gap-1">
                <span className="text-label-md">Search the help guide</span>
                <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
              </label>
              <div className="flex flex-wrap gap-2">
                {results.map((item) => (
                  <Button key={item.id} variant="secondary" size="sm" className="whitespace-normal" onClick={() => {
                    setAnswer(item); setTopic(item.q); setStep("answer");
                  }}>{item.q}</Button>
                ))}
              </div>
              {!results.length ? <p>No matching help topics.</p> : null}
              {callback?.current ? <Button variant="link" onClick={() => setStep("callback")}>Manage your callback</Button> : null}
            </>
          ) : null}
          {step === "answer" && answer ? (
            <>
              <h2 className="text-title-md">{answer.q}</h2>
              <p>{answer.a}</p>
              <Link className="text-primary underline" href={`/help#${answer.section}`}>Read more</Link>
              <p className="text-title-md">Did this solve it?</p>
              <div className="flex gap-2">
                <Button variant="secondary" onClick={() => { setOpen(false); setStep("start"); }}>Yes</Button>
                <Button variant="secondary" onClick={() => setStep("contact")}>No</Button>
              </div>
            </>
          ) : null}
          {step === "contact" ? (
            <>
              {inHours && support?.phone ? (
                <p>Call us: <a className="text-primary underline" href={`tel:${support.phone}`}>{support.phone}</a></p>
              ) : (
                <>
                  {!inHours && opening && schedule ? <p>We&apos;re open {formatDateTime(opening, { tz: viewerTz ?? schedule.timezone, weekday: true, showZone: true })}.</p> : null}
                  {callbackAvailable ? (
                    signedIn
                      ? <Button onClick={() => setStep("callback")}>Request a call back</Button>
                      : <Button asChild><Link href={signInUrl(typeof window === "undefined" ? "/" : returnPath())}>Sign in to request a call back</Link></Button>
                  ) : null}
                </>
              )}
              {bookingCode ? <p>Booking reference: {bookingCode}</p> : null}
            </>
          ) : null}
          {step === "callback" ? (
            !signedIn ? (
              <Button asChild><Link href={signInUrl(typeof window === "undefined" ? "/" : returnPath())}>Sign in to request a call back</Link></Button>
            ) : !callback ? (
              <p>Loading callback details…</p>
            ) : callback.current && !editing ? (
              <>
                <p>We&apos;ll call {callback.current.phoneMasked} on {formatWindow(callback.current.start, callback.current.end, viewerTz ?? schedule?.timezone ?? "UTC")}.</p>
                <p>Reference: {callback.current.publicCode}</p>
                {callbackAvailable ? <Button variant="secondary" onClick={() => { setTopic(callback.current?.topic ?? ""); setNote(callback.current?.note ?? ""); setEditing(true); }}>Reschedule</Button> : null}
                <Button variant="secondary" disabled={busy} onClick={() => void cancelCallback()}>Cancel callback</Button>
              </>
            ) : !callbackAvailable ? (
              <p>Callbacks are currently unavailable.</p>
            ) : !callback.phoneMasked ? (
              <>
                <p>Add and verify your phone to request a call back</p>
                <Button asChild><Link href={profileLink}>Add phone number</Link></Button>
              </>
            ) : (
              <>
                <p>We&apos;ll call {callback.phoneMasked}. <Link className="text-primary underline" href={profileLink}>Change number</Link></p>
                <label className="grid gap-1">
                  <span className="text-label-md">Topic</span>
                  <Input value={topic} maxLength={120} onChange={(event) => setTopic(event.target.value)} />
                </label>
                <label className="grid gap-1">
                  <span className="text-label-md">Note (optional)</span>
                  <Textarea value={note} maxLength={10000} onChange={(event) => setNote(event.target.value)} />
                </label>
                <fieldset className="space-y-2">
                  <legend className="text-label-md">Choose a callback window</legend>
                  {callback.windows.map((window) => (
                    <label key={window.start} className="flex min-h-11 items-center gap-2">
                      <input type="radio" name="callback-window" value={window.start} checked={selected === window.start}
                        disabled={window.full} onChange={() => setSelected(window.start)} />
                      {formatWindow(window.start, window.end, viewerTz ?? schedule?.timezone ?? "UTC")}{window.full ? " — Full" : ""}
                    </label>
                  ))}
                  {!callback.windows.length ? <p>No callback windows are available.</p> : null}
                </fieldset>
                <Button disabled={!selected || !topic.trim() || busy} onClick={() => void saveCallback()}>
                  {editing ? "Save new window" : "Request callback"}
                </Button>
              </>
            )
          ) : null}
          <div className="border-t border-border pt-3">
            <Link href={contactHref} className="text-primary underline" onClick={() => setOpen(false)}>Send a message</Link>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Selectors for dialogs, popovers and menus that other components open over the page. */
const OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[aria-modal="true"]',
  "[data-radix-popper-content-wrapper]",
  '[role="listbox"]',
  '[role="menu"]',
  "[data-overlay-open]",
].join(",");

/**
 * True while any other overlay (date picker, location popup, menus, dialogs) is open, so the
 * Help launcher hides instead of covering its buttons. The help panel itself is excluded.
 */
function useOtherOverlayOpen(helpOpen: boolean): boolean {
  const [other, setOther] = useState(false);
  useEffect(() => {
    if (helpOpen) return;
    const check = () => {
      const found = Array.from(document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)).some(
        (el) => !el.closest("[data-help-panel]") && el.getClientRects().length > 0,
      );
      setOther(found);
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state", "hidden", "aria-modal", "data-overlay-open"] });
    return () => observer.disconnect();
  }, [helpOpen]);
  return other;
}
