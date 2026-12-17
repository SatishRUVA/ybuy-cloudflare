"use client";

import { ArrowLeft, ChevronDown } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState, type ReactNode } from "react";
import { useFrame } from "@/components/staff-app/staff-shell";
import { Banner, Pill, SBtn, SSelect, STextarea, useModal } from "@/components/staff-app/ui";
import {
  CHANNEL_LABEL, OUTCOME_LABEL, PRIORITY_LABEL, PRIORITY_TONE, STAGE_LABEL, STAGE_TONE, TEAM_LABEL, TYPE_LABEL,
  dueLabel, fmtDate, fmtTime, initials, money,
} from "@/lib/staff/format";
import { cn } from "@/lib/utils/cn";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { accountActionsSpec } from "./account-actions";
import {
  askInfoSpec, assignSpec, closeNowSpec, copyCode, decisionSpec, escalateSpec, legalHoldSpec, logCallSpec, mergeSpec,
  reopenSpec, resolveSpec, transferSpec, type Run,
} from "./case-actions";
import type { CaseDetail as Detail, CaseEvent, CasePerson } from "./types";

const WORK_STAGES = ["new", "open", "waiting_customer", "waiting_other", "under_review"] as const;

/** The case screen (scenarios A7–A25): header, banners, actions, conversation, evidence, related, details. */
export function CaseDetailView({ d, run, onBack, onOpen, onChanged }: { d: Detail; run: Run; onBack: () => void; onOpen: (id: string) => void; onChanged: () => void }) {
  const { frame } = useFrame();
  const modal = useModal();
  const rpc = useStaffRpc();
  const [tab, setTab] = useState<"conv" | "evidence" | "related">("conv");
  const c = d.case;
  const now = Date.now();
  const due = dueLabel(c, now, frame?.supportOpen ?? true);
  const open = c.status === "open" || c.status === "waiting";
  const meId = frame?.me.userId;
  const isAdmin = d.role === "super_admin";
  const canWork = !isAdmin && (d.role !== "agent" || c.assignee === meId);
  const hasEvidence = Boolean(d.evidence && (d.evidence.photos.length || d.evidence.thread.length));

  const banners: ReactNode[] = [];
  if (c.mergedInto) banners.push(<Banner key="m" tone="blue">Merged into <b>{c.mergedInto}</b>. Work happens there.</Banner>);
  if (c.legalHold) banners.push(<Banner key="lh" tone="red"><b>Legal hold.</b> This case won’t close automatically and its messages are kept.</Banner>);
  if (c.assignee && c.assignee !== meId && open) {
    const owner = d.staff.find((s) => s.userId === c.assignee);
    if (owner?.available) banners.push(<Banner key="own" tone="blue"><b>{owner.name}</b> owns this case and is online. Check with them before replying.</Banner>);
  }
  if (open) for (const x of c.sameBooking) {
    banners.push(
      <Banner key={`sb-${x.id}`} tone="amber" actions={canWork ? (
        <>
          <SBtn size="sm" onClick={() => void run("staff_case_update", "link", { other: x.id }, null, "Cases linked.")}>Link the two cases</SBtn>
          <SBtn size="sm" variant="primary" onClick={() => modal.open(mergeSpec(d, x, run))}>Combine into this case…</SBtn>
        </>
      ) : null}>
        <b>Same booking:</b> {x.publicCode} from {x.customerName} · {x.subject}
      </Banner>,
    );
  }
  if (c.linked.length) banners.push(
    <Banner key="ln" tone="green">
      Linked: {c.linked.map((l, i) => <span key={l.id}>{i ? ", " : ""}<button type="button" className="font-semibold underline" onClick={() => onOpen(l.id)}>{l.publicCode}</button></span>)}. One decision covers both.
    </Banner>,
  );
  if (c.stage === "pending_approval" && c.decision) banners.push(
    <Banner key="pa" tone="purple">
      <b>Waiting for approval:</b> {OUTCOME_LABEL[c.decision.outcome]} {money(c.decision.amountCents)}. {c.decision.by === meId ? "A supervisor will approve or return it. You’ll get an alert." : "A supervisor needs to approve this."}
    </Banner>,
  );
  if (c.stage === "appeal_review" && c.appeal) banners.push(
    <Banner key="ap" tone="red"><b>Appeal by {c.appeal.byName}:</b> “{c.appeal.reason}”{c.decision ? ` Original decision: ${OUTCOME_LABEL[c.decision.outcome]} ${money(c.decision.amountCents)}.` : ""}</Banner>,
  );
  if (c.stage === "under_review" && c.caseType === "dispute" && !c.decision && c.waitParty === null && d.events.some((e) => e.kind === "system" && e.body.startsWith("No reply by the deadline"))) {
    banners.push(
      <Banner key="nr" tone="amber" actions={canWork ? <SBtn size="sm" variant="primary" onClick={() => modal.open(decisionSpec(d, run))}>Review default decision…</SBtn> : null}>
        <b>They didn’t respond by the deadline.</b> Policy: decide for the side that did respond.
      </Banner>,
    );
  }
  if (c.escalated) banners.push(<Banner key="es" tone="amber"><b>Asked a supervisor</b>{c.escalatedBy ? ` (${c.escalatedBy})` : ""}: {c.escalationReason}</Banner>);

  return (
    <section aria-label={`Case ${c.publicCode ?? ""}`} className="flex min-w-0 flex-col rounded-staff-card border border-border bg-card shadow-staff">
      <div className="border-b border-border px-4 pt-3 pb-3">
        <button type="button" onClick={onBack} className="mb-2 inline-flex items-center gap-1 text-label-md text-primary md:hidden">
          <ArrowLeft aria-hidden="true" className="size-4" /> All cases
        </button>
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <p className="text-label-md text-muted-foreground">
            <button type="button" onClick={() => copyCode(c.publicCode)} className="font-semibold hover:underline" title="Copy">{c.publicCode}</button>
            {" · "}{TYPE_LABEL[c.caseType] ?? c.caseType}{c.category ? ` · ${c.category}` : ""} · via {CHANNEL_LABEL[c.channel] ?? c.channel} · opened {fmtTime(c.createdAt, frame?.timeZone)}
          </p>
          <div className="ml-auto text-right">
            <p className={cn("text-label-lg", due.tone === "late" ? "text-destructive" : "text-foreground")}>{due.text}</p>
            <p className="text-label-sm text-muted-foreground">{c.queueName} · {TEAM_LABEL[c.team ?? ""] ?? c.team}</p>
          </div>
        </div>
        <h2 className="mt-1 text-title-lg">{c.subject}</h2>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          <Pill tone={STAGE_TONE[c.stage]}>{STAGE_LABEL[c.stage] ?? c.stage}</Pill>
          <Pill tone={PRIORITY_TONE[c.priority]}>{PRIORITY_LABEL[c.priority] ?? c.priority}</Pill>
          {c.caseType !== "support" ? <Pill tone="green">{TYPE_LABEL[c.caseType]}</Pill> : null}
          {c.tags.map((t) => <Pill key={t} tone="neutral">#{t}</Pill>)}
        </div>
        {banners.length ? <div className="mt-3 flex flex-col gap-2">{banners}</div> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {open && !c.assignee && !isAdmin ? (
            <SBtn variant="primary" onClick={() => void run("staff_case_action", "assign", {}, null, "Assigned to you.")}>Assign to me</SBtn>
          ) : null}
          {open && canWork ? (
            <>
              <SBtn onClick={() => modal.open(askInfoSpec(d, run))}>Ask for information…</SBtn>
              {c.caseType === "callback" ? <SBtn onClick={() => modal.open(logCallSpec(d, run))}>Log call outcome…</SBtn> : null}
              {c.caseType === "dispute" && c.stage !== "pending_approval" && !c.decision ? (
                <SBtn variant="warn" onClick={() => modal.open(decisionSpec(d, run))}>Record decision…</SBtn>
              ) : null}
              <SBtn variant="primary" onClick={() => modal.open(resolveSpec(d, run))}>Mark resolved…</SBtn>
            </>
          ) : null}
          {c.status === "resolved" && !isAdmin ? (
            <>
              <SBtn onClick={() => modal.open(reopenSpec(d, run))}>Reopen…</SBtn>
              {canWork ? <SBtn variant="danger" onClick={() => modal.open(closeNowSpec(d, run))}>Close now…</SBtn> : null}
            </>
          ) : null}
          {!isAdmin ? (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild><SBtn>More <ChevronDown aria-hidden="true" className="size-4" /></SBtn></DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="start" sideOffset={4} className="z-50 min-w-56 rounded-staff-card border border-border bg-card p-1 text-foreground shadow-staff-modal" data-staff-app="">
                  {open && canWork ? <MenuItem onSelect={() => modal.open(assignSpec(d, run))}>Assign to a teammate…</MenuItem> : null}
                  {open && canWork ? <MenuItem onSelect={() => modal.open(transferSpec(d, run))}>Move to another queue…</MenuItem> : null}
                  {open && canWork && d.role === "agent" ? <MenuItem onSelect={() => modal.open(escalateSpec(d, run))}>Ask a supervisor…</MenuItem> : null}
                  {d.role !== "agent" ? <MenuItem onSelect={() => modal.open(legalHoldSpec(d, run))}>{c.legalHold ? "Take off legal hold…" : "Put on legal hold…"}</MenuItem> : null}
                  <MenuItem onSelect={() => copyCode(c.publicCode)}>Copy case code</MenuItem>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          ) : null}
        </div>
      </div>

      <div className="grid min-h-0 flex-1 xl:grid-cols-case-detail">
        <div className="flex min-w-0 flex-col border-border xl:border-r">
          <div role="tablist" aria-label="Case sections" className="flex gap-1 border-b border-border px-3">
            {([["conv", "Conversation"], ["evidence", "Evidence"], ["related", "Related"]] as const).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                className={cn("-mb-px inline-flex min-h-11 items-center gap-1.5 border-b-2 px-2 text-label-lg",
                  tab === k ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {label}
                {k === "evidence" && hasEvidence ? <span aria-label="has evidence" className="size-2 rounded-full bg-muted-foreground" /> : null}
                {k === "related" && d.related.length ? <span className="text-label-sm text-muted-foreground">{d.related.length}</span> : null}
              </button>
            ))}
          </div>
          <div role="tabpanel" className="flex min-h-80 flex-1 flex-col gap-3 p-4">
            {tab === "conv" ? <Conversation d={d} /> : tab === "evidence" ? <Evidence d={d} onAsk={canWork && open ? () => modal.open(askInfoSpec(d, run)) : undefined} /> : <Related d={d} onOpen={onOpen} />}
          </div>
          {tab === "conv" && (canWork || isAdmin) && c.status !== "closed" ? <Composer d={d} run={run} notesOnly={isAdmin} /> : null}
        </div>
        <Details d={d} run={run} canWork={canWork && open} onAccount={isAdmin ? undefined : (p) => modal.open(accountActionsSpec(d, p, rpc, onChanged))} />
      </div>
      {modal.node}
    </section>
  );
}

function MenuItem({ children, onSelect }: { children: ReactNode; onSelect: () => void }) {
  return (
    <DropdownMenu.Item onSelect={onSelect} className="flex min-h-9 cursor-pointer items-center rounded-staff-control px-2.5 text-body-md outline-none data-highlighted:bg-surface-low">
      {children}
    </DropdownMenu.Item>
  );
}

function sideLabel(side?: string | null) {
  return side === "owner" ? "Owner" : side === "renter" ? "Renter" : "Customer";
}

function EventRow({ e, d }: { e: CaseEvent; d: Detail }) {
  const { frame } = useFrame();
  const at = fmtTime(e.at, frame?.timeZone);
  if (e.kind === "system") {
    return (
      <div className="flex gap-2 text-body-md text-muted-foreground">
        <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
        <p>{e.body} <span className="text-label-sm">· {at}</span></p>
      </div>
    );
  }
  if (e.kind === "note") {
    return (
      <div className="rounded-staff-card border border-warning/40 bg-warning-container/50 px-3 py-2">
        <p className="text-label-md text-muted-foreground"><b className="text-primary">Internal note</b> · {e.author} · {at}</p>
        <p className="mt-0.5 text-body-md whitespace-pre-wrap">{highlightMentions(e.body)}</p>
      </div>
    );
  }
  if (e.kind === "customer") {
    return (
      <div className="rounded-staff-card bg-surface-low px-3 py-2">
        <p className="flex flex-wrap items-center gap-1.5 text-label-md text-muted-foreground">
          <span aria-hidden="true" className="grid size-5 place-items-center rounded-full bg-selected text-label-sm text-selected-foreground">{initials(e.author)}</span>
          <b className="text-foreground">{e.author}</b><Pill tone="neutral">{sideLabel(e.side)}</Pill> · {at}
        </p>
        <p className="mt-1 text-body-md whitespace-pre-wrap">{e.body}</p>
      </div>
    );
  }
  const to = e.toParty === "both" ? "renter and owner" : e.toParty && e.toParty !== "customer"
    ? d.people.find((p) => p.side === e.toParty)?.name ?? e.toParty : d.case.customerName;
  return (
    <div className="rounded-staff-card bg-info-container/60 px-3 py-2">
      <p className="text-label-md text-muted-foreground"><b className="text-primary-strong">{e.author ?? "YBuy (automatic)"}</b> → {to} · {at}</p>
      <p className="mt-1 text-body-md whitespace-pre-wrap">{e.body}</p>
    </div>
  );
}

function highlightMentions(body: string): ReactNode {
  return body.split(/(@[A-Z][a-z]+ [A-Z][a-z]+)/g).map((part, i) => (part.startsWith("@") ? <b key={i}>{part}</b> : part));
}

function Conversation({ d }: { d: Detail }) {
  if (!d.events.length) return <p className="text-body-md text-muted-foreground">No messages yet.</p>;
  return <>{d.events.map((e, i) => <EventRow key={`${e.at}-${i}`} e={e} d={d} />)}</>;
}

function Evidence({ d, onAsk }: { d: Detail; onAsk?: () => void }) {
  const { frame } = useFrame();
  const ev = d.evidence;
  if (!ev || (!ev.photos.length && !ev.thread.length && !ev.bookingEvents.length)) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-body-md text-muted-foreground">No photos or messages from the booking yet.</p>
        {onAsk ? <SBtn onClick={onAsk}>Ask for photos…</SBtn> : null}
      </div>
    );
  }
  return (
    <>
      {ev.photos.length ? (
        <div>
          <h3 className="text-label-lg">Handoff photos and checks</h3>
          <ul className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {ev.photos.map((p, i) => (
              <li key={i} className="rounded-staff-card border border-border p-2.5 text-body-md">
                <b>{p.label}</b> · {p.count} photo{p.count === 1 ? "" : "s"}
                <p className="text-label-sm text-muted-foreground">{p.by} · {fmtTime(p.at, frame?.timeZone)}</p>
                {p.note ? <p className="mt-1">{p.note}</p> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {ev.thread.length ? (
        <div>
          <h3 className="text-label-lg">Messages between renter and owner</h3>
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {ev.thread.map((m, i) => (
              <li key={i} className={cn("max-w-4/5 rounded-staff-card px-3 py-1.5 text-body-md", m.side === "owner" ? "self-end bg-selected" : "bg-surface-low")}>
                <span className="block text-label-sm text-muted-foreground">{sideLabel(m.side)} · {fmtTime(m.at, frame?.timeZone)}</span>{m.body}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {ev.bookingEvents.length ? (
        <div>
          <h3 className="text-label-lg">Booking timeline</h3>
          <ul className="mt-1.5 text-body-md">
            {ev.bookingEvents.map((b, i) => <li key={i}>{b.kind.replace(/_/g, " ")} · <span className="text-muted-foreground">{fmtTime(b.at, frame?.timeZone)}</span></li>)}
          </ul>
        </div>
      ) : null}
    </>
  );
}

function Related({ d, onOpen }: { d: Detail; onOpen: (id: string) => void }) {
  if (!d.related.length) return <p className="text-body-md text-muted-foreground">No other cases with these people or this booking.</p>;
  return (
    <ul className="divide-y divide-border rounded-staff-card border border-border">
      {d.related.map((r) => (
        <li key={r.id}>
          <button type="button" onClick={() => onOpen(r.id)} className="flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-left hover:bg-surface-low">
            <b className="text-label-lg">{r.publicCode}</b><span className="min-w-0 flex-1 truncate text-body-md">{r.subject}</span>
            {r.sameBooking ? <Pill tone="amber">Same booking</Pill> : null}
            <Pill tone={STAGE_TONE[r.stage ?? ""]}>{STAGE_LABEL[r.stage ?? ""] ?? r.stage}</Pill>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Composer({ d, run, notesOnly }: { d: Detail; run: Run; notesOnly: boolean }) {
  const c = d.case;
  const sides = notesOnly ? [] : d.booking ? (["renter", "owner"] as const) : (["customer"] as const);
  const [to, setTo] = useState<string>(notesOnly ? "note" : c.customerSide ?? "customer");
  const [body, setBody] = useState("");
  const [follow, setFollow] = useState<"none" | "wait" | "resolve">("none");
  const [busy, setBusy] = useState(false);
  const note = to === "note";
  const mentions = d.staff.filter((s) => s.name && body.includes(`@${s.name}`)).map((s) => s.userId);

  async function send() {
    if (!body.trim() || busy) return;
    setBusy(true);
    const ok = note
      ? await run("staff_case_update", "note", { body, mentions }, null, "Note added.")
      : await run("staff_case_update", "message", { party: to, body, followUp: follow }, null, "Reply sent.");
    setBusy(false);
    if (ok) { setBody(""); setFollow("none"); }
  }

  return (
    <div className="m-3 mt-0 rounded-staff-card border border-border">
      <div role="tablist" aria-label="Write to" className="flex gap-1 border-b border-border px-2">
        {[...sides.map((s) => [s, s === "customer" ? `Reply to ${c.customerName ?? "customer"}` : `Reply to ${s}`]), ["note", "Internal note"]].map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={to === k} onClick={() => setTo(k!)}
            className={cn("-mb-px min-h-10 border-b-2 px-2 text-label-md whitespace-nowrap", to === k ? "border-primary text-foreground" : "border-transparent text-muted-foreground")}>
            {label}
          </button>
        ))}
      </div>
      <STextarea aria-label={note ? "Internal note" : "Reply"} rows={3} value={body} onChange={(e) => setBody(e.target.value)}
        className={cn("rounded-none border-0", note && "bg-warning-container/30")}
        placeholder={note ? "Only staff see this. Type @ and a name to alert a teammate." : "They get an email and an in-app message."} />
      <div className="flex flex-wrap items-center gap-2 border-t border-border p-2">
        {!note && d.savedReplies.length ? (
          <SSelect aria-label="Saved replies" className="w-auto max-w-60" value="" onChange={(e) => {
            const r = d.savedReplies.find((x) => x.id === e.target.value);
            if (!r) return;
            const amount = d.case.decision ? money(d.case.decision.amountCents) : d.case.amountCents ? money(d.case.amountCents) : "{amount}";
            setBody(r.body.replaceAll("{amount}", amount));
            setFollow(r.followUp);
          }}>
            <option value="">Saved replies</option>
            {d.savedReplies.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
          </SSelect>
        ) : null}
        {!note ? (
          <SSelect aria-label="After sending" className="w-auto" value={follow} onChange={(e) => setFollow(e.target.value as typeof follow)}>
            <option value="none">Keep open</option>
            <option value="wait">Wait for their reply (48h)</option>
            <option value="resolve">Send and resolve</option>
          </SSelect>
        ) : null}
        <SBtn variant="primary" className="ml-auto" disabled={!body.trim() || busy} onClick={() => void send()}>{note ? "Add note" : "Send"}</SBtn>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-5 items-center gap-2 py-1">
      <dt className="col-span-2 text-label-md text-muted-foreground">{label}</dt>
      <dd className="col-span-3 text-body-md">{children}</dd>
    </div>
  );
}

function Details({ d, run, canWork, onAccount }: { d: Detail; run: Run; canWork: boolean; onAccount?: (p: CasePerson) => void }) {
  const { frame } = useFrame();
  const c = d.case;
  const supervisor = d.role === "admin";
  const tz = frame?.timeZone;
  return (
    <aside aria-label="Case details" className="flex flex-col gap-5 bg-surface-low/40 p-4">
      <div>
        <h3 className="text-title-md">Details</h3>
        <dl className="mt-1">
          <Row label="Status">
            {canWork && (WORK_STAGES as readonly string[]).includes(c.stage) ? (
              <SSelect aria-label="Status" value={c.stage} onChange={(e) => void run("staff_case_update", "stage", { stage: e.target.value }, null, "Status changed.")}>
                {WORK_STAGES.map((s) => <option key={s} value={s} disabled={s === "new"}>{STAGE_LABEL[s]}</option>)}
              </SSelect>
            ) : STAGE_LABEL[c.stage]}
          </Row>
          <Row label="Priority">
            {canWork && supervisor ? (
              <SSelect aria-label="Priority" value={c.priority} onChange={(e) => void run("staff_case_action", "priority", { priority: e.target.value }, "Priority changed", "Priority changed.")}>
                {Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </SSelect>
            ) : PRIORITY_LABEL[c.priority]}
          </Row>
          <Row label="Queue">{c.queueName}</Row>
          <Row label="Department">{TEAM_LABEL[c.team ?? ""] ?? c.team}</Row>
          <Row label="Assignee">
            {supervisor && canWork ? (
              <SSelect aria-label="Assignee" value={c.assignee ?? ""} onChange={(e) => void run("staff_case_action", "assign", { assignee: e.target.value }, "Reassigned", "Assigned.")}>
                <option value="" disabled>Unassigned</option>
                {d.staff.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
              </SSelect>
            ) : c.assigneeName ?? "Unassigned"}
          </Row>
          <Row label="First reply">{c.firstReplyAt ? "Sent" : `Due ${fmtTime(c.respondBy, tz)}`}</Row>
          <Row label="Resolve by">{fmtTime(c.resolveBy, tz)}</Row>
          {c.waitUntil ? <Row label="Reply due">{fmtTime(c.waitUntil, tz)}</Row> : null}
          {c.category ? (
            <Row label="Category">
              {canWork ? (
                <SSelect aria-label="Category" value={c.category} onChange={(e) => void run("staff_case_update", "category", { category: e.target.value }, null, "Category changed.")}>
                  {d.categories.map((k) => <option key={k}>{k}</option>)}
                </SSelect>
              ) : c.category}
            </Row>
          ) : null}
          {c.resolution ? <Row label="Resolution">{c.resolution}</Row> : null}
          {c.appealUntil ? <Row label="Appeal until">{fmtTime(c.appealUntil, tz)}</Row> : null}
        </dl>
      </div>
      <div>
        <h3 className="text-title-md">People</h3>
        <ul className="mt-2 flex flex-col gap-3">{d.people.map((p) => <Person key={p.id} p={p} onAccount={onAccount} />)}</ul>
      </div>
      {d.booking ? (
        <div>
          <h3 className="text-title-md">Booking {d.booking.publicCode}</h3>
          <p className="mt-1 text-label-lg">{d.booking.title}</p>
          <p className="text-label-sm text-muted-foreground">{fmtDate(d.booking.startDate)}–{fmtDate(d.booking.endDate)}{d.booking.area ? ` · ${d.booking.area}` : ""}</p>
          <dl className="mt-2">
            <Row label="Renter paid"><b>{money(d.booking.renterPaidCents)}</b></Row>
            <Row label="Owner gets">{money(d.booking.ownerGetsCents)}</Row>
            {d.booking.refundedCents ? <Row label="Refunded">{money(d.booking.refundedCents)}</Row> : null}
            <Row label="Damage waiver">{d.booking.waiver ? "Yes (charges capped at $50)" : "No"}</Row>
            <Row label="Item value">{money(d.booking.itemValueCents)}</Row>
            <Row label="Deposit hold">{money(d.booking.holdCents)}</Row>
            {c.amountCents ? <Row label="Amount claimed">{money(c.amountCents)}</Row> : null}
            {c.decision ? <Row label="Decision">{OUTCOME_LABEL[c.decision.outcome]} {money(c.decision.amountCents)}{c.decision.state === "pending" ? " (awaiting approval)" : ""}</Row> : null}
          </dl>
        </div>
      ) : null}
    </aside>
  );
}

function Person({ p, onAccount }: { p: CasePerson; onAccount?: (p: CasePerson) => void }) {
  const flags = [
    p.status === "restricted" ? <Pill key="r" tone="red">Restricted</Pill> : null,
    p.status === "suspended" ? <Pill key="s" tone="red">Suspended</Pill> : null,
    p.status !== "restricted" && p.status !== "suspended" && p.status !== "active" ? <Pill key="o" tone="red">{p.status.replace(/_/g, " ")}</Pill> : null,
    p.warned ? <Pill key="w" tone="amber">Warned</Pill> : null,
    p.payoutsBlocked ? <Pill key="p" tone="red">Payouts blocked</Pill> : null,
    p.listingsHidden ? <Pill key="l" tone="amber">Listings hidden</Pill> : null,
    p.idCheck ? <Pill key="i" tone="blue">ID check requested</Pill> : null,
    p.idVerified ? <Pill key="v" tone="green">ID verified (Stripe)</Pill> : null,
  ].filter(Boolean);
  return (
    <li>
      <div className="flex gap-2.5">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-selected text-label-md text-selected-foreground">{initials(p.name)}</span>
        <div className="min-w-0 text-body-md">
          <b>{p.name}</b>
          <p className="text-label-sm text-muted-foreground">
            {sideLabel(p.side)} · {p.phoneVerified ? "phone verified" : <span className="text-destructive">not verified</span>}
            {p.phone ? ` · ${p.phone}` : ""} · {p.otherCases} other case{p.otherCases === 1 ? "" : "s"}
          </p>
          {flags.length ? <div className="mt-1 flex flex-wrap gap-1">{flags}</div> : null}
        </div>
      </div>
      {p.pending ? (
        <div className="mt-1.5">
          <Banner tone="purple">
            <b>Waiting for Trust &amp; safety:</b> {p.pending.changes.join(", ")} · asked by {p.pending.by ?? "an agent"}
          </Banner>
        </div>
      ) : null}
      {onAccount ? <SBtn size="sm" className="mt-1.5 w-full" onClick={() => onAccount(p)}>Account actions</SBtn> : null}
    </li>
  );
}
