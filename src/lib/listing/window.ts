/**
 * Pure helpers for the owner wizard (docs/listing-rules.md). Every limit comes in as an argument
 * from get_app_config; nothing here knows a number. The database re-checks everything on save.
 */

const MS_DAY = 86_400_000;

export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
/** Monday first, as shown to owners. */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

export type DayMode = "all" | "weekdays" | "weekends" | "pick";
export const DAY_SETS: Record<Exclude<DayMode, "pick">, number[]> = {
  all: [0, 1, 2, 3, 4, 5, 6],
  weekdays: [1, 2, 3, 4, 5],
  weekends: [0, 6],
};

export function dayModeOf(days: readonly number[]): DayMode {
  const key = [...days].sort().join(",");
  for (const [mode, set] of Object.entries(DAY_SETS)) {
    if (set.join(",") === key) return mode as DayMode;
  }
  return "pick";
}

export function daysText(days: readonly number[]): string {
  const mode = dayModeOf(days);
  if (mode === "all") return "every day";
  if (mode === "weekdays") return "weekdays";
  if (mode === "weekends") return "weekends";
  return WEEKDAY_ORDER.filter((d) => days.includes(d)).map((d) => WEEKDAY_SHORT[d]).join(", ") || "no days";
}

const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const addDaysIso = (iso: string, n: number) => new Date(toMs(iso) + n * MS_DAY).toISOString().slice(0, 10);
export const diffDays = (a: string, b: string) => Math.round((toMs(b) - toMs(a)) / MS_DAY);

export function localTodayIso(now = new Date()): string {
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${m}-${d}`;
}

export type WindowChoice = {
  from: "now" | "date";
  fromDate: string;
  /** Length in days, or "date" to use `endDate`. */
  life: number | "date";
  endDate: string;
};

/** Opening and closing day (both inclusive) for what the owner picked, clamped to the limits. */
export function computeWindow(
  c: WindowChoice,
  today: string,
  limits: { maxOpenDays: number; maxAdvanceDays: number },
): { opensOn: string; closesOn: string; days: number } {
  const wanted = c.from === "date" && c.fromDate ? c.fromDate : today;
  const opensOn = wanted < today ? today : wanted > addDaysIso(today, limits.maxAdvanceDays) ? addDaysIso(today, limits.maxAdvanceDays) : wanted;
  let days: number;
  if (c.life === "date") {
    days = c.endDate ? diffDays(opensOn, c.endDate) + 1 : limits.maxOpenDays;
  } else {
    days = c.life;
  }
  days = Math.max(1, Math.min(limits.maxOpenDays, days));
  return { opensOn, closesOn: addDaysIso(opensOn, days - 1), days };
}

/** Which standard length matches an open window, so a saved window re-opens in the same state. */
export function lifeOf(days: number, presets: readonly number[]): number | "date" {
  return presets.includes(days) ? days : "date";
}

/** First day a renter can pick up: the later of the opening day and today plus notice. */
export const firstBookableDay = (opensOn: string, today: string, noticeDays: number) => {
  const withNotice = addDaysIso(today, noticeDays);
  return withNotice > opensOn ? withNotice : opensOn;
};

/** Discounts the window is too short for, e.g. ["weekly", "monthly"]. */
export function discountsThatWontApply(
  windowDays: number,
  d: { weeklyBps: number; monthlyBps: number; weeklyMinDays: number; monthlyMinDays: number },
): ("weekly" | "monthly")[] {
  const out: ("weekly" | "monthly")[] = [];
  if (d.weeklyBps > 0 && windowDays < d.weeklyMinDays) out.push("weekly");
  if (d.monthlyBps > 0 && windowDays < d.monthlyMinDays) out.push("monthly");
  return out;
}

/** About `bps` of the item's value per day, never below the configured minimum. A hint only. */
export function suggestedDailyCents(valueCents: number, bps: number, minCents: number): number {
  if (!(valueCents > 0)) return 0;
  return Math.max(Math.round((valueCents * bps) / 10_000), minCents);
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export type HourRange = { open: string; close: string };

/** Merges touching ranges ("08:00–12:00" + "12:00–17:00" → "08:00–17:00"). */
export function mergeRanges(ranges: HourRange[]): HourRange[] {
  const sorted = [...ranges].sort((a, b) => minutes(a.open) - minutes(b.open));
  const out: HourRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && minutes(r.open) <= minutes(last.close)) {
      if (minutes(r.close) > minutes(last.close)) last.close = r.close;
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

/** "9 AM" or "9:30 AM". */
export function clockLabel(hhmm: string): string {
  const m = minutes(hhmm);
  const h = Math.floor(m / 60);
  const min = m % 60;
  return `${h % 12 || 12}${min ? `:${String(min).padStart(2, "0")}` : ""} ${h >= 12 ? "PM" : "AM"}`;
}

export const rangeLabel = (r: HourRange) => `${clockLabel(r.open)} – ${clockLabel(r.close)}`;

/** Back-to-back windows of `slotMinutes` that fit in the ranges. */
export function slotWindows(ranges: HourRange[], slotMinutes: number): string[] {
  const out: string[] = [];
  for (const r of mergeRanges(ranges)) {
    for (let t = minutes(r.open); t + slotMinutes <= minutes(r.close); t += slotMinutes) {
      out.push(`${clockLabel(toClock(t))}–${clockLabel(toClock(t + slotMinutes))}`);
    }
  }
  return out;
}

export function toClock(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Ranges for chosen preset ids, in the order the config lists them. */
export function presetRanges(presets: { id: string; open: string; close: string }[], chosen: readonly string[]): HourRange[] {
  return presets.filter((p) => chosen.includes(p.id)).map((p) => ({ open: p.open, close: p.close }));
}

/** Which preset ids exactly produce the saved hours of one open weekday; null means custom hours. */
export function presetsMatching(
  presets: { id: string; open: string; close: string }[],
  saved: HourRange[],
): string[] | null {
  if (saved.length === 0) return null;
  const key = (rs: HourRange[]) => rs.map((r) => `${r.open}-${r.close}`).sort().join("|");
  const ids = presets.filter((p) => saved.some((r) => r.open === p.open && r.close === p.close)).map((p) => p.id);
  const rebuilt = presetRanges(presets, ids);
  return ids.length > 0 && key(rebuilt) === key(saved) ? ids : null;
}

/** Whole-hour "HH:00" options for the custom-hours pickers. */
export const hourOptions = (fromHour: number, toHour: number) =>
  Array.from({ length: toHour - fromHour + 1 }, (_, i) => toClock((fromHour + i) * 60));
