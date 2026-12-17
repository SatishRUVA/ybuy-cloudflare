"use client";

import {
  Activity, BadgePercent, Bell, BookOpen, CalendarDays, ChartColumn, ChartLine, ChevronDown, CircleDollarSign,
  ClipboardCheck, Clock, CreditCard, Eye, FileClock, FileText, Filter, Flag, Gauge, Home, IdCard, Inbox, KeyRound,
  Landmark, ListChecks, Lock, LogOut, Mail, Megaphone, Menu, MessageSquareText, Moon, PanelLeft, Phone, Route,
  Scale, Search, Send, ShieldCheck, SlidersHorizontal, Sun, Tags, ToggleRight, Undo2, User, UserCog, Users,
  UsersRound, X, ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { callStaffRpc } from "@/lib/supabase/rpc";
import { APP_LABEL, APP_NAME, APP_ROLE, CASES_PATH, navFor, STREAMS, type NavIcon, type StaffAppId } from "@/lib/staff/apps";
import { SwitchRoleButton } from "./switch-role-button";
import { cn } from "@/lib/utils/cn";

export type Frame = {
  me: { userId: string; name: string; role: string; roleLabel: string; title: string; team: string; available: boolean };
  supportOpen: boolean;
  timeZone: string;
  onCall: string | null;
  counts: { open: number; overdue: number; triage: number; approvals: number };
  queues: Array<{ id: string; name: string; stream: string; open: number }>;
  streams: Array<{ id: string; open: number }>;
  alertsUnread: number;
  /** Owner testing: roles this account may switch to. */
  switchRoles?: string[];
};

const FrameContext = createContext<{ frame: Frame | null; reload: () => void; app: StaffAppId } | null>(null);

/** The signed-in staff member, counts and support hours, for pages inside the shell. */
export function useFrame() {
  const v = useContext(FrameContext);
  if (!v) throw new Error("useFrame outside StaffShell");
  return v;
}

type Alert = { id: string; text: string; ticketId: string | null; createdAt: string; read: boolean };

const ICONS: Record<NavIcon, typeof Home> = {
  home: Home, inbox: Inbox, chart: ChartColumn, triage: Filter, approvals: ShieldCheck, team: UsersRound,
  messages: Mail, audit: FileClock, fees: CircleDollarSign, rules: ListChecks, users: Users, people: Gauge,
  hours: Clock, routing: Route, caserules: Scale, staff: UserCog, macros: MessageSquareText, privacy: SlidersHorizontal,
  phone: Phone, customer: User, search: Search, book: BookOpen, refund: Undo2, card: CreditCard, payout: Landmark,
  flag: Flag, id: IdCard, takedown: ShieldAlert, lock: Lock, quality: ClipboardCheck, calendar: CalendarDays,
  megaphone: Megaphone, request: Send, analytics: ChartLine, moderation: Eye, category: Tags, promo: BadgePercent,
  template: FileText, roles: KeyRound, switch: ToggleRight, health: Activity,
};
const TEAM: Record<string, string> = {
  support: "Customer support", finance: "Finance", trust: "Trust & safety", engineering: "Engineering", leadership: "Leadership",
};
const THEME_KEY = "ybuy-staff-theme";
const SLIM_KEY = "ybuy-staff-slim";

function initials(name: string) {
  return name.replace(/[^A-Za-z ]/g, "").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";
}
function ago(iso: string, now: number) {
  const m = Math.round((now - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
function readStore(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStore(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage can be unavailable; the setting then lasts for this visit */
  }
}

/** The staff app frame from the prototypes: white sidebar, top bar, alerts, light/dark and slim mode. */
export function StaffShell({ app, children }: { app: StaffAppId; children: React.ReactNode }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const [frame, setFrame] = useState<Frame | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [slim, setSlim] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const [queuesOpen, setQueuesOpen] = useState(true);
  const bellRef = useRef<HTMLDivElement>(null);
  const casesPath = CASES_PATH[app];

  const load = useCallback(async () => {
    const client = getSupabaseBrowserClient();
    if (!client) return;
    try {
      setFrame(await callStaffRpc<Frame>(client, "staff_app_frame", { p_app: app }));
    } catch {
      /* the page itself shows errors; the frame keeps its last counts */
    }
  }, [app]);

  useEffect(() => {
    setTheme(readStore(THEME_KEY) === "dark" ? "dark" : "light");
    setSlim(readStore(SLIM_KEY) === "1");
    setNow(Date.now());
    void load();
    const tick = setInterval(() => setNow(Date.now()), 30000);
    const poll = setInterval(() => void load(), 60000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [load]);

  useEffect(() => {
    void load();
    setDrawer(false);
  }, [pathname, params, load]);

  const toggleSlim = useCallback(() => {
    setSlim((s) => {
      writeStore(SLIM_KEY, s ? "0" : "1");
      toast(s ? "Navigation expanded." : "Navigation collapsed. Press [ to expand.");
      return !s;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "[" && !e.metaKey && !e.ctrlKey && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !t.isContentEditable && !document.querySelector("[role=dialog]")) {
        e.preventDefault();
        toggleSlim();
      }
      if (e.key === "Escape") setBellOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) setBellOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("click", onClick);
    };
  }, [toggleSlim]);

  async function openBell() {
    const next = !bellOpen;
    setBellOpen(next);
    if (!next) return;
    const client = getSupabaseBrowserClient();
    if (!client) return;
    try {
      const r = await callStaffRpc<{ items: Alert[] }>(client, "staff_alerts_list");
      setAlerts(r.items);
    } catch {
      setAlerts([]);
    }
  }
  async function markRead(id?: string) {
    const client = getSupabaseBrowserClient();
    if (!client) return;
    await callStaffRpc(client, "staff_alerts_read", { p_alert: id ?? null }).catch(() => null);
    setAlerts((xs) => (xs ?? []).map((a) => (!id || a.id === id ? { ...a, read: true } : a)));
    void load();
  }
  async function setAvailable() {
    const client = getSupabaseBrowserClient();
    if (!client || !frame) return;
    const next = !frame.me.available;
    try {
      await callStaffRpc(client, "staff_set_available", { p_available: next });
      toast(next ? "You're available for new cases." : "You're away. Automatic assignment skips you.");
      await load();
    } catch {
      toast.error("Your status didn't change. Try again.");
    }
  }
  async function signOut() {
    const client = getSupabaseBrowserClient();
    await client?.auth.signOut();
    router.replace(`/${app}/sign-in`);
  }
  function switchTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    writeStore(THEME_KEY, next);
  }

  const clock = useMemo(() => {
    if (now === null) return "";
    try {
      return new Date(now).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
    } catch {
      return new Date(now).toLocaleString();
    }
  }, [now]);

  const active = (href: string) => (href === `/${app}` ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));
  const qParam = params.get("queue");
  const sParam = params.get("stream");
  const count = (k?: "open" | "triage" | "approvals") => {
    if (!k || !frame) return null;
    const n = frame.counts[k];
    return { n, hot: k === "open" ? frame.counts.overdue > 0 : n > 0 };
  };

  const linkClass = (on: boolean) => cn(
    "flex min-h-9 items-center gap-2.5 rounded-staff-control px-2.5 text-body-md font-medium text-foreground hover:bg-surface-low",
    on && "bg-selected font-semibold text-selected-foreground",
    slim && "justify-center px-0",
  );

  const nav = navFor(app, frame?.me.team).map((entry, i) => {
    if (entry.kind === "section") return slim ? <hr key={i} className="my-2 border-border" /> : <p key={i} className="px-2.5 pt-3 pb-1 text-label-sm text-muted-foreground">{entry.label}</p>;
    if (entry.kind === "link") {
      const Icon = ICONS[entry.icon];
      const c = count(entry.count);
      const on = active(entry.href) && !(casesPath === entry.href && (qParam || sParam));
      return (
        <Link key={entry.href} href={entry.href} aria-current={on ? "page" : undefined} className={linkClass(on)} title={slim ? entry.label : undefined}>
          <Icon aria-hidden="true" className={cn("size-5 shrink-0", on ? "text-primary" : "text-muted-foreground")} />
          {slim ? <span className="sr-only">{entry.label}</span> : <span className="truncate">{entry.label}</span>}
          {c && c.n > 0 && !slim ? (
            <span className={cn("ml-auto min-w-6 text-right text-label-md tabular-nums", c.hot ? "font-semibold text-destructive" : "text-muted-foreground")}>{c.n}</span>
          ) : null}
        </Link>
      );
    }
    if (slim || !frame || !casesPath) return null;
    if (entry.kind === "queues") {
      return (
        <div key={i}>
          <button type="button" aria-expanded={queuesOpen} onClick={() => setQueuesOpen((o) => !o)}
            className="flex min-h-9 w-full items-center gap-1 px-2.5 pt-2 text-label-sm text-muted-foreground hover:text-foreground">
            {entry.label} <ChevronDown aria-hidden="true" className={cn("size-4 transition-transform", !queuesOpen && "-rotate-90")} />
          </button>
          {queuesOpen ? frame.queues.map((q) => {
            const on = pathname === casesPath && qParam === q.id;
            return (
              <Link key={q.id} href={`${casesPath}?queue=${q.id}`} aria-current={on ? "page" : undefined} className={linkClass(on)}>
                <span className="truncate font-normal">{q.name}</span>
                <span className="ml-auto min-w-6 text-right text-label-md tabular-nums text-muted-foreground">{q.open}</span>
              </Link>
            );
          }) : null}
        </div>
      );
    }
    return (
      <div key={i}>
        <p className="px-2.5 pt-3 pb-1 text-label-sm text-muted-foreground">Streams</p>
        {STREAMS.map((s, n) => {
          const on = pathname === casesPath && sParam === s.id;
          return (
            <Link key={s.id} href={`${casesPath}?stream=${s.id}`} aria-current={on ? "page" : undefined} className={linkClass(on)}>
              <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-md bg-surface-low text-label-sm text-muted-foreground">{n + 1}</span>
              <span className="truncate">{s.label}</span>
              <span className="ml-auto min-w-6 text-right text-label-md tabular-nums text-muted-foreground">{frame.streams.find((x) => x.id === s.id)?.open ?? 0}</span>
            </Link>
          );
        })}
      </div>
    );
  });

  const sidebar = (
    <nav aria-label={`${APP_NAME[app]} sections`} className="flex h-full flex-col gap-0.5 overflow-hidden border-r border-border bg-card p-3">
      <div className={cn("flex items-center gap-2 px-2 pb-3", slim && "justify-center px-0")}>
        <Link href={`/${app}`} className="flex min-h-11 items-center gap-2 text-title-md text-foreground">
          <span aria-hidden="true" className="grid size-7 place-items-center rounded-md bg-primary text-label-lg text-primary-foreground">Y</span>
          {slim ? <span className="sr-only">{APP_NAME[app]}</span> : APP_NAME[app]}
        </Link>
      </div>
      {/* The links scroll on short screens; the profile and sign-out stay pinned at the bottom. */}
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1">{nav}</div>
      <div className="flex shrink-0 flex-col gap-2 border-t border-border pt-3">
        {frame ? (
          <div className={cn("flex items-center gap-2 px-1", slim && "justify-center")}>
            <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-selected text-label-md text-selected-foreground">{initials(frame.me.name)}</span>
            {slim ? null : (
              <span className="min-w-0">
                <span className="block truncate text-label-lg text-foreground">{frame.me.name}</span>
                <span className="block truncate text-body-md text-muted-foreground">{frame.me.roleLabel} · {TEAM[frame.me.team] ?? frame.me.team}</span>
              </span>
            )}
          </div>
        ) : null}
        {frame && app !== "admin" && !slim ? (
          <button type="button" aria-pressed={frame.me.available} onClick={() => void setAvailable()}
            className="flex min-h-10 items-center gap-2 rounded-lg border border-border px-3 text-label-md hover:bg-surface-low">
            <span aria-hidden="true" className={cn("size-2.5 rounded-full", frame.me.available ? "bg-success" : "bg-surface-highest")} />
            {frame.me.available ? "Status: available. Set to away" : "Status: away. Set to available"}
          </button>
        ) : null}
        {frame && !slim && (frame.switchRoles ?? []).length > 1 ? (
          <div role="group" aria-label="Switch role (testing)" className="flex flex-col gap-1">
            <span className="px-1 text-label-sm text-muted-foreground">Testing: work as</span>
            {(["support", "supervisor", "admin"] as const).filter((a) => a !== app && (frame.switchRoles ?? []).includes(APP_ROLE[a])).map((a) => (
              <SwitchRoleButton key={a} app={a} label={APP_LABEL[a]}
                className="min-h-9 justify-start border border-border bg-card px-3 text-label-md text-foreground hover:bg-surface-low" />
            ))}
          </div>
        ) : null}
        <button type="button" onClick={() => void signOut()} className={cn("flex min-h-10 items-center gap-2 rounded-lg px-3 text-label-md text-muted-foreground hover:bg-surface-low hover:text-foreground", slim && "justify-center px-0")}>
          <LogOut aria-hidden="true" className="size-4" />{slim ? <span className="sr-only">Sign out</span> : "Sign out"}
        </button>
        <button type="button" onClick={toggleSlim} aria-label={slim ? "Expand navigation" : "Collapse navigation"} title="Press [ to collapse or expand"
          className={cn("hidden min-h-10 items-center gap-2 rounded-lg px-3 text-label-md text-muted-foreground hover:bg-surface-low md:flex", slim && "justify-center px-0")}>
          <PanelLeft aria-hidden="true" className="size-4" />{slim ? null : "Collapse"}
        </button>
      </div>
    </nav>
  );

  const ctx = useMemo(() => ({ frame, reload: () => void load(), app }), [frame, load, app]);

  return (
    <div data-staff-app={app} data-theme={theme} className="min-h-dvh bg-background text-foreground">
      <div className={cn("grid min-h-dvh md:grid-cols-staff", slim && "md:grid-cols-staff-slim")}>
        <aside className="sticky top-0 hidden h-dvh md:block">{sidebar}</aside>
        {drawer ? (
          <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
            <button type="button" aria-label="Close menu" className="absolute inset-0 bg-scrim" onClick={() => setDrawer(false)} />
            <div className="relative h-full w-72 max-w-full">{sidebar}</div>
          </div>
        ) : null}
        <div className="flex min-w-0 flex-col">
          <header className="sticky top-0 z-30 flex flex-wrap items-center gap-3 border-b border-border bg-card/95 px-4 py-2 backdrop-blur">
            <button type="button" className="grid size-11 place-items-center rounded-lg border border-border md:hidden" aria-label="Open menu" onClick={() => setDrawer(true)}>
              <Menu aria-hidden="true" className="size-5" />
            </button>
            {casesPath ? (
              <form role="search" className="flex min-w-0 flex-1 basis-56 md:max-w-md"
                onSubmit={(e) => {
                  e.preventDefault();
                  const q = new FormData(e.currentTarget).get("q")?.toString().trim();
                  router.push(q ? `${casesPath}?q=${encodeURIComponent(q)}` : casesPath);
                }}>
                <label className="relative w-full">
                  <span className="sr-only">Search cases, people, bookings</span>
                  <Search aria-hidden="true" className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <input name="q" type="search" defaultValue={params.get("q") ?? ""} placeholder="Search cases, people, bookings"
                    className="min-h-10 w-full rounded-lg bg-surface-low pr-3 pl-9 text-body-md outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                </label>
              </form>
            ) : <span className="flex-1" />}
            <span className="hidden items-center gap-1.5 text-body-md text-muted-foreground lg:flex" aria-live="off">
              <Clock aria-hidden="true" className="size-4" />{clock}
            </span>
            {frame && app !== "admin" ? (
              <span className={cn("hidden rounded-full px-2.5 py-0.5 text-label-sm md:inline-flex", frame.supportOpen ? "bg-success-container text-success-foreground" : "bg-warning-container text-warning-foreground")}>
                {frame.supportOpen ? "Support hours: open" : "Outside support hours · SLA timers paused"}
              </span>
            ) : null}
            <button type="button" onClick={switchTheme} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              className="ml-auto grid size-10 place-items-center rounded-lg border border-border hover:bg-surface-low md:ml-0">
              {theme === "dark" ? <Sun aria-hidden="true" className="size-4" /> : <Moon aria-hidden="true" className="size-4" />}
            </button>
            <div ref={bellRef} className="relative">
              <button type="button" onClick={() => void openBell()} aria-haspopup="true" aria-expanded={bellOpen}
                aria-label={`Alerts${frame?.alertsUnread ? `, ${frame.alertsUnread} unread` : ""}`}
                className="relative grid size-10 place-items-center rounded-lg border border-border hover:bg-surface-low">
                <Bell aria-hidden="true" className="size-4" />
                {frame?.alertsUnread ? <span className="absolute -top-1 -right-1 min-w-5 rounded-full bg-destructive px-1 text-center text-label-sm text-primary-foreground">{frame.alertsUnread}</span> : null}
              </button>
              {bellOpen ? (
                <div role="dialog" aria-label="Alerts" className="absolute right-0 z-40 mt-2 w-80 overflow-hidden rounded-xl border border-border bg-card shadow-sheet">
                  <div className="flex items-center justify-between border-b border-border px-3 py-2">
                    <strong className="text-label-lg">Your alerts</strong>
                    <span className="flex gap-1">
                      <button type="button" className="min-h-8 rounded-md border border-border px-2 text-label-sm hover:bg-surface-low" onClick={() => void markRead()}>Mark all as read</button>
                      <button type="button" aria-label="Close alerts" className="grid size-8 place-items-center rounded-md hover:bg-surface-low" onClick={() => setBellOpen(false)}><X aria-hidden="true" className="size-4" /></button>
                    </span>
                  </div>
                  <ul className="max-h-96 overflow-y-auto">
                    {alerts === null ? <li className="p-3 text-body-md text-muted-foreground">Loading…</li> : alerts.length === 0 ? (
                      <li className="p-3 text-body-md text-muted-foreground">No alerts.</li>
                    ) : alerts.map((a) => (
                      <li key={a.id}>
                        <button type="button" className={cn("block w-full border-b border-border px-3 py-2 text-left hover:bg-surface-low", !a.read && "bg-selected")}
                          onClick={() => {
                            void markRead(a.id);
                            setBellOpen(false);
                            if (a.ticketId && casesPath) router.push(`${casesPath}?case=${a.ticketId}`);
                          }}>
                          <span className={cn("block text-body-md", !a.read && "font-semibold")}>{a.text}</span>
                          <span className="block text-label-sm text-muted-foreground">{now ? ago(a.createdAt, now) : ""}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </header>
          <main id="main" className="flex-1 px-4 pt-5 pb-16 md:px-6">
            <FrameContext.Provider value={ctx}>{children}</FrameContext.Provider>
          </main>
        </div>
      </div>
    </div>
  );
}

/** Page heading used by every staff app page. */
export function StaffPageHeader({ title, sub, actions }: { title: string; sub?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-headline-md text-foreground">{title}</h1>
        {sub ? <p className="mt-0.5 max-w-3xl text-body-md text-muted-foreground">{sub}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
