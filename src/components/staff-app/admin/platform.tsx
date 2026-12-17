"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { reasonSpec, reviewSpec, type ChangeRow } from "@/components/staff-app/admin/review";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, Pill, SBtn, SCard, SSelect, STable, SInput, Td, useModal } from "@/components/staff-app/ui";
import { fmtDate, fmtSince, money, type Tone } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

export type AdminConsoleView =
  | "fees" | "listing-rules" | "accounts" | "moderation" | "categories" | "discounts"
  | "who-uses-ybuy" | "roles" | "switches" | "privacy";

type Settings = Record<string, number | boolean | string[]>;
type Person = {
  id: string; name: string; usesYBuyAs: string; joinedAt: string; openCases: number; status: string;
  warned: boolean; payoutsBlocked: boolean; verified: { email: boolean; phone: boolean; id: boolean; age: boolean };
};
type Listing = { id: string; item: string; owner: string; category: string; reason: string; photos: number; createdAt: string; status: string };
type ReviewEvent = { id: string; item: string; owner: string; action: string; reason: string | null; createdAt: string };
type Category = { id: string; name: string; liveListings: number; idCheckThresholdCents: number; active: boolean };
type BannedItem = { id: string; name: string; keywords: string };
type Promotion = { id: string; code: string; kind: string; value: number; budgetCents: number; spentCents: number; uses: number; endsAt: string | null; status: string };
type Campaign = { id: string; name: string; points: number; startsAt: string | null; endsAt: string | null; status: string };
type Switch = { key: string; enabled: boolean; environment: string; rolloutPercent: number; emergencyOff: boolean };
type Group = { label: string; count: number; percent: number };
type ConsoleData = {
  config?: Settings;
  items?: Person[] | Listing[] | Switch[];
  reviewEvents?: ReviewEvent[];
  categories?: Category[];
  bannedItems?: BannedItem[];
  promotions?: Promotion[];
  campaigns?: Campaign[];
  minimumGroup?: number;
  aboutYou?: boolean;
  members?: number;
  answered?: number;
  ageBands?: Group[];
  aboutYouGroups?: Group[];
};

const TITLES: Record<AdminConsoleView, [string, string]> = {
  fees: ["Fees and pricing", "What YBuy charges owners and renters, and the limits on discounts and the damage waiver. Card processing fees are paid by YBuy."],
  "listing-rules": ["Listing rules", "Limits owners see when they list an item. Minimum age to rent or list is 18 and can’t be changed here."],
  accounts: ["Customer accounts", "Account status and verification. Case details stay in the support apps; here you only see how many cases someone has."],
  moderation: ["Moderation", "Items automatic checks held back before they went live. Trust & safety handles reports about live items."],
  categories: ["Categories and banned items", "What can be listed, and the ID check threshold for each category."],
  discounts: ["Promotions", "Discount codes and credits. YBuy pays for every discount, so owners always get their full earnings."],
  "who-uses-ybuy": ["Who uses YBuy", "Totals only. No one at YBuy can see a single person’s answer, and this data is never used for search, prices, approvals or fraud checks."],
  roles: ["Roles and permissions", "What each role can see and do. Change a person’s role on Staff and org chart."],
  switches: ["Feature switches", "Turn features on or off without a new release. Changes in Production take effect within a minute."],
  privacy: ["Privacy and data", "Who can see customer contact details, how long messages are kept, and the optional “About you” question."],
};

const CONFIG_FIELDS: Record<"fees" | "listing-rules", Array<{ key: string; label: string; unit?: string; min: number; max: number }>> = {
  fees: [
    { key: "ownerFeeBps", label: "Owner fee", unit: "%", min: 0, max: 22 },
    { key: "renterFeeBps", label: "Renter service fee", unit: "%", min: 0, max: 22 },
    { key: "waiverFeeBps", label: "Damage waiver price", unit: "% of the rental", min: 0, max: 30 },
    { key: "waiverCapCents", label: "Most a renter pays with the waiver", unit: "$", min: 0, max: 500 },
    { key: "weeklyMinDays", label: "Weekly discount starts at", unit: "days", min: 2, max: 14 },
    { key: "monthlyMinDays", label: "Monthly discount starts at", unit: "days", min: 14, max: 60 },
    { key: "maxDiscountPercent", label: "Largest discount an owner can set", unit: "%", min: 1, max: 99 },
  ],
  "listing-rules": [
    { key: "minPhotos", label: "Fewest photos per listing", min: 1, max: 8 },
    { key: "maxPhotos", label: "Most photos per listing", min: 1, max: 20 },
    { key: "maxOpenDays", label: "Longest a listing can stay open", unit: "days", min: 7, max: 365 },
    { key: "requestHours", label: "Time owners have to answer a request", unit: "hours", min: 1, max: 48 },
    { key: "idCheckOverCents", label: "Ask for an ID check when an item is worth more than", unit: "$", min: 0, max: 10000 },
    { key: "maxDeliveryFeeCents", label: "Highest delivery fee (both trips)", unit: "$", min: 0, max: 200 },
    { key: "maxRadiusMiles", label: "Farthest delivery distance", unit: "miles", min: 1, max: 100 },
    { key: "maxSetupFeeCents", label: "Highest setup fee", unit: "$", min: 0, max: 500 },
  ],
};

const AS_MONEY = new Set(["waiverCapCents", "idCheckOverCents", "maxDeliveryFeeCents", "maxSetupFeeCents"]);
const AS_PERCENT = new Set(["ownerFeeBps", "renterFeeBps", "waiverFeeBps"]);
function configDisplay(key: string, value: number | boolean | string[]) {
  if (typeof value !== "number") return Array.isArray(value) ? value.join(", ") : String(value);
  if (AS_MONEY.has(key)) return money(value);
  if (AS_PERCENT.has(key)) return `${value / 100}%`;
  if (key === "retentionYears") return `${value} years`;
  if (key === "minGroup") return `${value} people`;
  if (key === "maxRadiusMiles") return `${value} miles`;
  if (key === "weeklyMinDays" || key === "monthlyMinDays") return `${value} days`;
  if (key === "requestHours") return `${value} hours`;
  if (key === "maxOpenDays") return `${value} days`;
  return String(value);
}
function toConfigValue(key: string, raw: FormDataEntryValue | null): number {
  const value = Number(raw);
  return AS_MONEY.has(key) || AS_PERCENT.has(key) ? Math.round(value * 100) : Math.round(value);
}

function TonePill({ value }: { value: string }) {
  const tone: Tone = value === "active" || value === "published" || value === "approved" ? "green"
    : value === "suspended" || value === "restricted" || value === "rejected" ? "red"
      : value === "pending_review" || value === "scheduled" ? "amber" : "neutral";
  const label = value === "pending_review" ? "Pending" : value.charAt(0).toUpperCase() + value.slice(1);
  return <Pill tone={tone}>{label}</Pill>;
}

function SettingsPage({ view, config, save }: { view: AdminConsoleView; config: Settings; save: (values: Settings, rows: ChangeRow[]) => void }) {
  const privacy = view === "privacy";
  const fields = view === "privacy"
    ? [
      { key: "retentionYears", label: "Delete messages on closed cases after", min: 1, max: 10, unit: "years" },
      { key: "minGroup", label: "Smallest group shown in totals", min: 5, max: 100, unit: "people" },
    ]
    : CONFIG_FIELDS[view as "fees" | "listing-rules"];
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next: Settings = {};
    for (const field of fields) next[field.key] = toConfigValue(field.key, form.get(field.key));
    if (privacy) {
      next.piiRoles = form.getAll("piiRole").map(String);
      next.aboutYou = form.get("aboutYou") === "on";
    }
    if (view === "fees") {
      if (Number(next.ownerFeeBps) + Number(next.renterFeeBps) > 2200) return void toast.error("Owner fee and renter fee together can be at most 22%.");
      if (Number(next.monthlyMinDays) <= Number(next.weeklyMinDays)) return void toast.error("The monthly discount must start after the weekly discount.");
    }
    if (view === "listing-rules" && Number(next.minPhotos) > Number(next.maxPhotos)) return void toast.error("The fewest photos can’t be more than the most photos.");
    const rows = Object.entries(next).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(config[key]))
      .map(([key, value]) => ({
        label: fields.find((field) => field.key === key)?.label ?? (key === "piiRoles" ? "Who can see full phone numbers and addresses" : "Ask customers the optional “About you” question"),
        from: key === "piiRoles" ? (config.piiRoles as string[]).join(", ") || "No one" : configDisplay(key, config[key] as number | boolean | string[]),
        to: key === "piiRoles" ? (value as string[]).join(", ") || "No one" : configDisplay(key, value as number | boolean | string[]),
      }));
    if (!rows.length) return void toast("Nothing changed.");
    save(next, rows);
  };
  return (
    <>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {view === "fees" ? (
          <>
            <SCard className="p-4">
              <h2 className="mb-3 text-title-md">Fees</h2>
              <p className="mb-3 text-body-md text-muted-foreground">Owner + renter fees: at most 22%.</p>
              <div className="grid gap-3 md:grid-cols-2">{fields.slice(0, 2).map((field) => (
                <Field key={field.key} label={field.label}><SInput type="number" name={field.key} min={field.min} max={field.max} step="0.01"
                  defaultValue={Number(config[field.key]) / 100} required /></Field>
              ))}</div>
            </SCard>
            <SCard className="p-4">
              <h2 className="mb-3 text-title-md">Damage waiver</h2>
              <div className="grid gap-3 md:grid-cols-2">{fields.slice(2, 4).map((field) => (
                <Field key={field.key} label={field.label}><SInput type="number" name={field.key} min={field.min} max={field.max} step="0.01"
                  defaultValue={Number(config[field.key]) / (AS_MONEY.has(field.key) ? 100 : 100)} required /></Field>
              ))}</div>
            </SCard>
            <SCard className="p-4">
              <h2 className="mb-3 text-title-md">Discounts</h2>
              <div className="grid gap-3 md:grid-cols-2">{fields.slice(4).map((field) => (
                <Field key={field.key} label={field.label}><SInput type="number" name={field.key} min={field.min} max={field.max}
                  defaultValue={Number(config[field.key] ?? 0)} required /></Field>
              ))}</div>
            </SCard>
          </>
        ) : privacy ? (
          <>
            <SCard className="p-4">
              <h2 className="mb-2 text-title-md">Who can see full phone numbers and addresses</h2>
              <p className="mb-3 text-body-md text-muted-foreground">Everyone else sees the last 4 digits and the street name only. Every time someone shows a full number it is written to the activity log.</p>
              <div className="flex flex-col gap-2">
                {([["supervisor", "Support supervisor"], ["trust", "Trust & safety"], ["admin", "Admin"]] as const).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-body-md">
                    <input type="checkbox" name="piiRole" value={key} defaultChecked={(config.piiRoles as string[]).includes(key)} />{label}
                  </label>
                ))}
              </div>
            </SCard>
            <SCard className="p-4">
              <h2 className="mb-3 text-title-md">Keeping data</h2>
              <Field label={fields[0]!.label}><SInput type="number" name="retentionYears" min={1} max={10} defaultValue={Number(config.retentionYears)} required /></Field>
            </SCard>
            <SCard className="p-4">
              <h2 className="mb-3 text-title-md">“About you” question</h2>
              <label className="flex items-center gap-2 text-body-md">
                <input type="checkbox" name="aboutYou" defaultChecked={Boolean(config.aboutYou)} />Ask customers the optional question
              </label>
              <p className="mt-2 text-label-sm text-muted-foreground">Gender (optional, with “Prefer not to say”). Never shown to other users or staff, never used for search, prices, approvals or fraud checks.</p>
              <div className="mt-3 max-w-xs"><Field label="Smallest group shown in totals"><SInput type="number" name="minGroup" min={5} max={100} defaultValue={Number(config.minGroup)} required /></Field></div>
            </SCard>
          </>
        ) : (
          <SCard className="p-4">
            <h2 className="mb-3 text-title-md">Photos and dates</h2>
            <div className="grid gap-3 md:grid-cols-2">
              {fields.map((field) => (
                <Field key={field.key} label={field.label}>
                  <SInput type="number" name={field.key} min={field.min} max={field.max} step={AS_MONEY.has(field.key) ? "0.01" : "1"}
                    defaultValue={Number(config[field.key] ?? 0) / (AS_MONEY.has(field.key) ? 100 : 1)} required />
                </Field>
              ))}
            </div>
          </SCard>
        )}
        {!privacy && view === "listing-rules" ? <SCard className="p-4"><p className="text-body-md text-muted-foreground">Minimum age to rent or list is 18 and can’t be changed here.</p></SCard> : null}
        <div><SBtn type="submit" variant="primary">Review changes</SBtn></div>
      </form>
    </>
  );
}

const PERMISSIONS = [
  "See full phone, email and address", "Refund limit", "Approve other people’s decisions", "Restrict accounts (temporary)",
  "Suspend accounts", "Handle chargebacks and payouts", "Change marketplace settings", "Manage staff", "Export customer data",
];
const ROLE_MATRIX: Array<[string, Array<string | boolean>]> = [
  ["Support agent", [false, "$200", false, false, false, false, false, false, false]],
  ["Support supervisor", [true, "$1,000", true, true, true, false, false, "Own team", false]],
  ["Finance specialist", [false, "$5,000", false, false, false, true, false, false, false]],
  ["Trust & safety", [true, "$0", false, true, "With approval", false, false, false, false]],
  ["Engineer", [false, "$0", false, false, false, false, false, false, false]],
  ["Admin", [true, "No limit", true, true, true, true, true, true, "With a reason"]],
];

function ReadonlyRoles() {
  return (
    <>
      <div className="overflow-x-auto rounded-staff-card border border-border bg-card shadow-staff">
        <table className="w-full border-collapse text-left text-body-md">
          <thead><tr><th className="bg-surface-low px-3 py-2.5 text-label-md">Permission</th>{ROLE_MATRIX.map(([role]) => <th key={role} className="bg-surface-low px-3 py-2.5 text-label-md">{role}</th>)}</tr></thead>
          <tbody>{PERMISSIONS.map((permission, index) => (
            <tr key={permission} className="border-t border-border">
              <th scope="row" className="px-3 py-2.5 text-left">{permission}</th>
              {ROLE_MATRIX.map(([role, values]) => {
                const value = values[index]!;
                return <td key={role} className="px-3 py-2.5 text-center">{typeof value === "boolean" ? value ? "✓" : "—" : value}</td>;
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="mt-3 text-label-sm text-muted-foreground">Every permission change is saved to the activity log. Admin exports need a written reason.</p>
    </>
  );
}

function Groups({ title, note, groups }: { title: string; note: string; groups: Group[] }) {
  return (
    <SCard className="p-4">
      <h2 className="text-title-md">{title}</h2><p className="mb-3 mt-1 text-label-sm text-muted-foreground">{note}</p>
      {groups.length ? <ul className="flex flex-col gap-2">{groups.map((group) => (
        <li key={group.label} className="flex items-center gap-2 text-body-md">
          <span className="w-32 shrink-0">{group.label}</span>
          <progress aria-label={`${group.label}: ${group.percent}%`} value={group.percent} max={100} className="h-2 min-w-0 flex-1 accent-primary" />
          <b className="w-14 text-right">{group.percent}%</b>
        </li>
      ))}</ul> : <EmptyNote>No groups meet the minimum size.</EmptyNote>}
    </SCard>
  );
}

function AccountTable({ people, onChange }: { people: Person[]; onChange: (p: Person) => void }) {
  return (
    <STable head={["Name", "Uses YBuy as", "Joined", "Verified", "Open cases", "Status", ""]} empty="No accounts found.">
      {people.map((p) => (
        <tr key={p.id}>
          <Td><b>{p.name}</b></Td><Td>{p.usesYBuyAs}</Td><Td>{fmtSince(p.joinedAt)}</Td>
          <Td>{[p.verified.email && "Email", p.verified.phone && "Phone", p.verified.id && "ID", p.verified.age && "18+"].filter(Boolean).join(" · ") || "—"}</Td>
          <Td>{p.openCases}</Td>
          <Td><TonePill value={p.warned && p.status === "active" ? "warned" : p.status} />{p.payoutsBlocked ? <span className="ml-1"><Pill tone="red">Payouts paused</Pill></span> : null}</Td>
          <Td><SBtn size="sm" onClick={() => onChange(p)}>Change status…</SBtn></Td>
        </tr>
      ))}
    </STable>
  );
}

function AdminRows({ rows, reviews, onChanged }: { rows: Listing[]; reviews: ReviewEvent[]; onChanged: () => void }) {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [tab, setTab] = useState<"Listings" | "Photos" | "Reviews">("Listings");
  function decide(row: Listing, action: "approve" | "reject") {
    const reject = action === "reject";
    modal.open(reasonSpec({
      title: reject ? `Remove ${row.item}?` : `Approve ${row.item}?`,
      what: reject ? ["The listing returns to its owner as a draft.", "The owner’s reason is saved to the activity log."] : ["The listing can go live.", "The review decision is saved to the activity log."],
      confirm: reject ? "Remove" : "Approve", done: reject ? "Listing removed." : "Listing approved.", danger: reject,
      save: async (reason) => {
        const result = await rpc(reject ? "staff_reject_listing" : "staff_approve_listing", { p_listing: row.id, p_reason: reason });
        if (result) onChanged();
        return Boolean(result);
      },
    }));
  }
  return (
    <>
      <div role="tablist" aria-label="Moderation queue" className="mb-3 flex flex-wrap gap-2">
        {(["Listings", "Photos", "Reviews"] as const).map((name) => <SBtn key={name} aria-selected={tab === name} onClick={() => setTab(name)}>{name} ({name === "Listings" ? rows.length : name === "Reviews" ? reviews.length : 0})</SBtn>)}
      </div>
      {tab === "Listings" ? (
        <STable head={["Item", "From", "Why it was held", "Status", ""]} empty="Nothing is waiting for review.">
          {rows.map((row) => <tr key={row.id}><Td><b>{row.item}</b><div className="text-label-sm text-muted-foreground">{row.category} · {row.photos} photos</div></Td>
            <Td>{row.owner}</Td><Td>{row.reason}</Td><Td><TonePill value="pending_review" /></Td>
            <Td><div className="flex flex-wrap gap-1.5"><SBtn size="sm" onClick={() => decide(row, "approve")}>Approve…</SBtn><SBtn size="sm" variant="danger" onClick={() => decide(row, "reject")}>Remove…</SBtn></div></Td></tr>)}
        </STable>
      ) : tab === "Photos" ? (
        <STable head={["Photo", "From", "Why it was held", "Status", ""]} empty="Nothing is waiting for photo review.">{null}</STable>
      ) : (
        <STable head={["Item", "Decision", "Reason", "When"]} empty="No review decisions yet.">
          {reviews.map((event) => <tr key={event.id}><Td><b>{event.item}</b><div className="text-label-sm text-muted-foreground">{event.owner}</div></Td>
            <Td><TonePill value={event.action} /></Td><Td>{event.reason || "No reason recorded"}</Td><Td>{fmtSince(event.createdAt)}</Td></tr>)}
        </STable>
      )}
      {modal.node}
    </>
  );
}

export function AdminConsole({ view }: { view: AdminConsoleView }) {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [data, setData] = useState<ConsoleData | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const load = useCallback(async () => setData(await rpc<ConsoleData>("staff_admin_console_data", { p_view: view, p_query: query })), [rpc, view, query]);
  useEffect(() => { void load(); }, [load]);
  const [title, sub] = TITLES[view];

  function saveSettings(values: Settings, rows: ChangeRow[]) {
    modal.open(reviewSpec({
      title: `Review changes to ${title.toLowerCase()}?`, rows,
      what: view === "fees"
        ? ["Applies to bookings made after you save. Bookings already made keep the fees they were made with.", "Listings and checkout show the new amounts right away."]
        : view === "listing-rules"
          ? ["New listings and edits to existing listings must follow the new limits.", "Live listings that break a new limit stay live until their owner next edits them.", "Booking requests already sent keep their current deadline."]
          : ["Messages on closed cases older than the retention period are deleted in the next nightly run. Cases on legal hold are kept.", "Who can see full contact details and demographic group size take effect after you save."],
      done: "Changes saved.",
      save: async (reason) => {
        const result = await rpc("staff_admin_console_save", { p_view: view, p_action: "settings", p_id: "", p_payload: values, p_reason: reason });
        if (result) void load();
        return Boolean(result);
      },
    }));
  }

  function changeAccount(person: Person) {
    const currentStatus = person.warned && person.status === "active" ? "warned" : person.status;
    modal.open({
      title: `Change status for ${person.name}`,
      body: (
        <>
          <Field label="Status"><SSelect name="status" defaultValue={currentStatus}>
            {["active", "warned", "restricted", "suspended"].map((status) => <option key={status} value={status}>{status[0]!.toUpperCase() + status.slice(1)}</option>)}
          </SSelect></Field>
          <label className="flex items-center gap-2 text-body-md"><input type="checkbox" name="payoutsBlocked" defaultChecked={person.payoutsBlocked} />Pause payouts</label>
        </>
      ),
      what: ["The new status is applied to this account.", "Suspending hides the customer’s listings and blocks future account activity.", "The customer is told about the change.", "Your reason is saved to the activity log."],
      confirm: "Review changes",
      onConfirm: (form) => {
        const status = String(form.get("status"));
        const payoutsBlocked = form.get("payoutsBlocked") === "on";
        const rows: ChangeRow[] = [
          { label: "Status", from: currentStatus, to: status },
          { label: "Payouts", from: person.payoutsBlocked ? "Paused" : "Available", to: payoutsBlocked ? "Paused" : "Available" },
        ];
        setTimeout(() => modal.open(reviewSpec({
          title: `Change ${person.name}’s status?`, rows, what: ["The customer is told.", "A suspension hides the customer’s listings.", "The change and reason are saved in the activity log."],
          done: "Account status changed.",
          save: async (reason) => {
            const result = await rpc("staff_admin_console_save", { p_view: "accounts", p_action: "account_status", p_id: person.id,
              p_payload: { status, payoutsBlocked }, p_reason: reason });
            if (result) void load();
            return Boolean(result);
          },
        })), 0);
      },
    });
  }

  function saveAction(action: string, id: string, payload: Record<string, unknown>, rows: ChangeRow[], what: ReactNode[], done: string, danger = false) {
    modal.open(reviewSpec({
      title: `Review ${action.replaceAll("_", " ")}?`, rows, what, done, danger,
      save: async (reason) => {
        const result = await rpc("staff_admin_console_save", { p_view: view, p_action: action, p_id: id, p_payload: payload, p_reason: reason });
        if (result) void load();
        return Boolean(result);
      },
    }));
  }

  function editCategory(category: Category) {
    modal.open({
      title: `Edit ${category.name}`,
      body: <>
        <Field label="ID check above ($)"><SInput name="threshold" type="number" min={0} max={10000} step="0.01" defaultValue={category.idCheckThresholdCents / 100} required /></Field>
        <label className="flex items-center gap-2 text-body-md"><input type="checkbox" name="active" defaultChecked={category.active} />Shown to customers</label>
      </>,
      what: ["New listings and edits follow the updated category settings.", "The category’s ID check threshold applies when a renter books.", "The change and reason are saved in the activity log."],
      confirm: "Review changes",
      onConfirm: (form) => {
        const threshold = Math.round(Number(form.get("threshold")) * 100);
        const active = form.get("active") === "on";
        const rows: ChangeRow[] = [
          { label: "ID check above", from: money(category.idCheckThresholdCents), to: money(threshold) },
          { label: "Shown to customers", from: category.active ? "Yes" : "No", to: active ? "Yes" : "No" },
        ];
        setTimeout(() => saveAction("category", category.id, { idCheckThresholdCents: threshold, active }, rows,
          ["The category settings take effect for new listings and edits.", "The change is saved to the activity log."], "Category updated."), 0);
      },
    });
  }

  function editBanned(item?: BannedItem) {
    modal.open({
      title: item ? `Edit ${item.name}` : "Add a banned item",
      body: <>
        <Field label="Banned"><SInput name="name" defaultValue={item?.name} required maxLength={100} /></Field>
        <Field label="Keywords the automatic check looks for"><SInput name="keywords" defaultValue={item?.keywords} required maxLength={500} /></Field>
      </>,
      what: ["The automatic listing check looks for these keywords.", "The change and reason are saved in the activity log."],
      confirm: item ? "Review changes" : "Add item",
      onConfirm: (form) => {
        const payload = { name: String(form.get("name") ?? "").trim(), keywords: String(form.get("keywords") ?? "").trim() };
        const rows: ChangeRow[] = [
          { label: "Banned item", from: item?.name ?? "New", to: payload.name },
          { label: "Keywords", from: item?.keywords ?? "—", to: payload.keywords },
        ];
        setTimeout(() => saveAction("banned_item", item?.id ?? "", payload, rows,
          ["The automatic check uses the updated banned-item list."], item ? "Banned item updated." : "Banned item added."), 0);
      },
    });
  }

  function newPromotion() {
    modal.open({
      title: "New promotion",
      body: <>
        <Field label="Code"><SInput name="code" required maxLength={30} autoCapitalize="characters" /></Field>
        <Field label="What it gives"><SSelect name="kind" defaultValue="percent"><option value="percent">Percent discount</option><option value="credit">Credit ($ cents)</option></SSelect></Field>
        <Field label="Value"><SInput name="value" type="number" min={1} required /></Field>
        <Field label="Budget ($)"><SInput name="budget" type="number" min="0.01" step="0.01" required /></Field>
        <Field label="Ends"><SInput name="endsAt" type="date" /></Field>
      </>,
      what: ["YBuy pays for this discount. Owners keep their full earnings.", "Redemptions count against the promotion budget.", "The promotion is saved to the activity log."],
      confirm: "Review promotion",
      onConfirm: (form) => {
        const payload = {
          code: String(form.get("code") ?? "").trim().toUpperCase(), kind: String(form.get("kind")),
          value: Number(form.get("value")), budgetCents: Math.round(Number(form.get("budget")) * 100), endsAt: String(form.get("endsAt") ?? ""),
        };
        setTimeout(() => saveAction("promo_create", "", payload, [
          { label: "Code", from: "New", to: payload.code },
          { label: "What it gives", from: "—", to: payload.kind === "percent" ? `${payload.value}%` : money(payload.value) },
          { label: "Who pays", from: "—", to: "YBuy" },
          { label: "Budget", from: "—", to: money(payload.budgetCents) },
        ], ["YBuy pays for every discount, so owners always get their full earnings."], "Promotion created."), 0);
      },
    });
  }

  function editSwitch(flag: Switch) {
    modal.open({
      title: `Change ${flag.key}`,
      body: <>
        <label className="flex items-center gap-2 text-body-md"><input name="enabled" type="checkbox" defaultChecked={flag.enabled} />Enabled</label>
        <Field label="Environment"><SSelect name="environment" defaultValue={flag.environment}>{["all", "development", "staging", "production"].map((x) => <option key={x}>{x}</option>)}</SSelect></Field>
        <Field label="Share of customers (%)"><SInput name="rolloutPercent" type="number" min={0} max={100} defaultValue={flag.rolloutPercent} required /></Field>
      </>,
      what: ["Changes in Production take effect within a minute.", "The rollout uses the same share for each customer on every request.", "Your reason is saved in the activity log."],
      confirm: "Review changes",
      onConfirm: (form) => {
        const payload = { enabled: form.get("enabled") === "on", environment: String(form.get("environment")), rolloutPercent: Number(form.get("rolloutPercent")) };
        const rows: ChangeRow[] = [
          { label: "Enabled", from: flag.enabled ? "On" : "Off", to: payload.enabled ? "On" : "Off" },
          { label: "Environment", from: flag.environment, to: payload.environment },
          { label: "Share of customers", from: `${flag.rolloutPercent}%`, to: `${payload.rolloutPercent}%` },
        ];
        setTimeout(() => saveAction("switch", flag.key, payload, rows, ["The switch is updated without a new release."], "Feature switch updated."), 0);
      },
    });
  }

  const initialConfig = data?.config;
  return (
    <>
      <StaffPageHeader title={title} sub={sub} />
      {!data ? <EmptyNote>Loading…</EmptyNote> : null}
      {data && (view === "fees" || view === "listing-rules" || view === "privacy") && initialConfig ? (
        <SettingsPage view={view} config={initialConfig} save={saveSettings} />
      ) : null}
      {data && view === "accounts" ? (
        <>
          <form onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); }} className="mb-3 flex max-w-lg gap-2">
            <SInput type="search" aria-label="Search accounts" placeholder="Search by name" value={search} onChange={(event) => setSearch(event.target.value)} />
            <SBtn type="submit">Search</SBtn>
          </form>
          <AccountTable people={(data.items ?? []) as Person[]} onChange={changeAccount} />
        </>
      ) : null}
      {data && view === "moderation" ? <AdminRows rows={(data.items ?? []) as Listing[]} reviews={data.reviewEvents ?? []} onChanged={() => void load()} /> : null}
      {data && view === "categories" ? (
        <>
          <h2 className="mb-2 mt-1 text-title-md">Categories</h2>
          <STable head={["Category", "Live listings", "ID check above", "Shown to customers", ""]} empty="No categories.">
            {(data.categories ?? []).map((category) => <tr key={category.id}><Td><b>{category.name}</b></Td><Td>{category.liveListings}</Td>
              <Td>{money(category.idCheckThresholdCents)}</Td><Td>{category.active ? <Pill tone="green">Yes</Pill> : <Pill>Hidden</Pill>}</Td>
              <Td><SBtn size="sm" onClick={() => editCategory(category)}>Edit…</SBtn></Td></tr>)}
          </STable>
          <div className="mb-2 mt-4 flex items-center justify-between gap-3">
            <h2 className="text-title-md">Banned items</h2><SBtn variant="primary" onClick={() => editBanned()}>Add a banned item…</SBtn>
          </div>
          <STable head={["Banned", "Keywords the automatic check looks for", ""]} empty="No banned items.">
            {(data.bannedItems ?? []).map((item) => <tr key={item.id}><Td><b>{item.name}</b></Td><Td>{item.keywords}</Td>
              <Td><SBtn size="sm" onClick={() => editBanned(item)}>Edit…</SBtn></Td></tr>)}
          </STable>
        </>
      ) : null}
      {data && view === "discounts" ? (
        <>
          <div className="mb-3 flex justify-end"><SBtn variant="primary" onClick={newPromotion}>New promotion…</SBtn></div>
          <STable head={["Code", "What it gives", "Budget used", "Uses", "Ends", "Status", ""]} empty="No promotions yet.">
            {(data.promotions ?? []).map((promo) => <tr key={promo.id}><Td><b>{promo.code}</b><div className="text-label-sm text-muted-foreground">Paid by YBuy</div></Td>
              <Td>{promo.kind === "percent" ? `${promo.value}%` : money(promo.value)}</Td>
              <Td>{money(promo.spentCents)} of {money(promo.budgetCents)}</Td><Td>{promo.uses}</Td><Td>{promo.endsAt ? fmtDate(promo.endsAt) : "—"}</Td>
              <Td><TonePill value={promo.status} /></Td><Td>{promo.status === "active" ? <SBtn size="sm" onClick={() => saveAction("promo_end", promo.id, {}, [
                { label: "Status", from: "Active", to: "Ended" },
              ], ["No new customer can use this promotion.", "The change and reason are saved in the activity log."], "Promotion ended.")}>End now…</SBtn> : null}</Td></tr>)}
          </STable>
          <h2 className="mb-2 mt-4 text-title-md">Reward campaigns</h2>
          <STable head={["Campaign", "Points", "Starts", "Ends", "Status"]} empty="No reward campaigns.">
            {(data.campaigns ?? []).map((campaign) => <tr key={campaign.id}><Td><b>{campaign.name}</b></Td><Td>{campaign.points.toLocaleString("en-US")}</Td>
              <Td>{campaign.startsAt ? fmtDate(campaign.startsAt) : "—"}</Td><Td>{campaign.endsAt ? fmtDate(campaign.endsAt) : "—"}</Td><Td><TonePill value={campaign.status} /></Td></tr>)}
          </STable>
        </>
      ) : null}
      {data && view === "who-uses-ybuy" ? (
        <>
          {!data.aboutYou ? <div className="mb-3 rounded-staff-card bg-warning-container px-3 py-2.5 text-body-md text-warning-foreground">The “About you” question is turned off. These totals use answers given before it was turned off.</div> : null}
          <div className="mb-3 grid gap-3 sm:grid-cols-2"><Pill>{(data.members ?? 0).toLocaleString("en-US")} members</Pill>
            <Pill>{data.answered ?? 0}% of members answered “About you”</Pill></div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Groups title="Age" note={`From date of birth, which everyone gives at sign-up (18+). ${(data.members ?? 0).toLocaleString("en-US")} members.`} groups={data.ageBands ?? []} />
            <Groups title="Gender" note={`Optional. ${data.answered ?? 0}% of members answered. Shares below are of those who answered.`} groups={data.aboutYouGroups ?? []} />
          </div>
          <p className="mt-2 text-label-sm text-muted-foreground">Groups smaller than {data.minimumGroup ?? 5} people are hidden.</p>
        </>
      ) : null}
      {data && view === "roles" ? <ReadonlyRoles /> : null}
      {data && view === "switches" ? (
        <STable head={["Feature", "What it does", "Development", "Production", "Share of customers", ""]} empty="No feature switches.">
          {((data.items ?? []) as Switch[]).map((flag) => (
            <tr key={flag.key}><Td><b>{flag.key}</b>{flag.emergencyOff ? <span className="ml-1"><Pill tone="red">Emergency</Pill></span> : null}</Td>
              <Td>Controls {flag.key.replaceAll("_", " ")}.</Td>
              <Td>{flag.enabled && (flag.environment === "all" || flag.environment === "development") ? <Pill tone="green">On</Pill> : <Pill>Off</Pill>}</Td>
              <Td>{flag.enabled && (flag.environment === "all" || flag.environment === "production") ? <Pill tone="green">On</Pill> : <Pill>Off</Pill>}</Td>
              <Td>{flag.enabled ? `${flag.rolloutPercent}%` : "—"}</Td>
              <Td><SBtn size="sm" onClick={() => editSwitch(flag)}>Change…</SBtn></Td></tr>
          ))}
        </STable>
      ) : null}
      {modal.node}
    </>
  );
}

type HealthRow = { name: string; status: string; detail: string; runNow: boolean; rpc?: string };
export function AdminHealth() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [items, setItems] = useState<HealthRow[] | null>(null);
  const load = useCallback(async () => setItems((await rpc<{ items: HealthRow[] }>("staff_health"))?.items ?? null), [rpc]);
  useEffect(() => { void load(); }, [load]);
  function run(job: HealthRow) {
    modal.open(reasonSpec({
      title: `Run ${job.name} now?`,
      what: ["The job processes due work once; running it again is safe.", "The run and your reason are saved in the activity log."],
      confirm: "Run now", done: "Job completed.",
      save: async (reason) => {
        const result = await rpc("staff_admin_job_run", { p_job: "apply-config-versions", p_reason: reason });
        if (result) void load();
        return Boolean(result);
      },
    }));
  }
  return (
    <>
      <StaffPageHeader title="Service health" sub="The outside services YBuy depends on, and the background jobs that keep money and bookings in sync." />
      {items ? <STable head={["Service", "Status", "Response time", "Notes"]} empty="No service health information.">
        {items.filter((x) => !x.runNow).map((item) => <tr key={item.name}><Td><b>{item.name}</b></Td><Td><TonePill value={item.status} /></Td><Td>—</Td><Td>{item.detail}</Td></tr>)}
      </STable> : <EmptyNote>Loading…</EmptyNote>}
      <h2 className="mb-2 mt-4 text-title-md">Background jobs</h2>
      {items ? <STable head={["Job", "Runs", "Last run", "Status", ""]} empty="No background jobs.">
        {items.filter((x) => x.runNow).map((item) => <tr key={item.name}><Td><b>{item.name}</b></Td><Td>Scheduled</Td><Td>—</Td><Td><TonePill value={item.status} /></Td>
          <Td><SBtn size="sm" onClick={() => run(item)}>Run now…</SBtn></Td></tr>)}
      </STable> : null}
      {modal.node}
    </>
  );
}
