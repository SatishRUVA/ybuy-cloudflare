"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useStaffAction } from "@/components/portal/use-staff-action";
import { useStaffData } from "@/components/portal/use-staff-data";

type Queue = {
  id: string; name: string; team: string; stream: string; firstReplyHours: number; resolveHours: number;
  autoAssign: boolean; supervisorOnly: boolean; position: number;
};
type Rule = { id?: string; name: string; kind: string | null; pattern: string | null; queue: string; priority: string | null; position: number; enabled: boolean };
type Setup = { queues: Queue[]; rules: Rule[]; priorities: string[]; triageWords: string };

const KINDS = [
  { value: "any", label: "Any request" },
  { value: "contact", label: "Question" },
  { value: "problem", label: "Booking problem" },
  { value: "callback", label: "Call back" },
];
const card = "rounded-lg border border-border bg-card p-5";

/** Admin: queue SLAs and assignment, and the routing rules that place new requests. */
export function RoutingView() {
  const { data, loading, error, refresh } = useStaffData<Setup>("staff_support_setup");
  const saveQueue = useStaffAction("staff_queue_save");
  const saveRule = useStaffAction("staff_routing_rule_save");
  const [queues, setQueues] = useState<Record<string, Queue>>({});
  const [rules, setRules] = useState<Record<string, Rule>>({});
  const [draft, setDraft] = useState<Rule | null>(null);
  if (loading && !data) return <Skeleton className="h-96 w-full" />;
  if (error || !data) return <Banner tone="error" title={error ?? "Routing settings are unavailable."} />;
  const q = (x: Queue) => queues[x.id] ?? x;
  const r = (x: Rule) => (x.id ? rules[x.id] ?? x : x);

  async function storeQueue(x: Queue) {
    if (await saveQueue.run({ p_queue: x, p_reason: `Queue ${x.name} updated` })) {
      toast.success(`${x.name} saved.`);
      await refresh();
    }
  }
  async function storeRule(x: Rule, remove = false) {
    if (await saveRule.run({ p_rule: x, p_delete: remove, p_reason: `${remove ? "Removed" : "Saved"} rule ${x.name}` })) {
      toast.success(remove ? "Rule removed." : "Rule saved.");
      setDraft(null);
      await refresh();
    }
  }

  const queueOptions = data.queues.map((x) => ({ value: x.id, label: x.name }));
  const priorityOptions = [{ value: "keep", label: "Keep priority" }, ...data.priorities.map((p) => ({ value: p, label: p[0]!.toUpperCase() + p.slice(1) }))];

  const ruleRow = (x: Rule, key: string, isDraft = false) => {
    const v = isDraft ? x : r(x);
    const set = (patch: Partial<Rule>) => (isDraft ? setDraft({ ...v, ...patch }) : setRules((all) => ({ ...all, [x.id!]: { ...v, ...patch } })));
    return (
      <li key={key} className="flex flex-wrap items-center gap-2 border-b border-border py-3 last:border-0">
        <Input aria-label="Rule name" className="w-52" value={v.name} onChange={(e) => set({ name: e.target.value })} />
        <Select aria-label="Request type" className="w-44" value={v.kind ?? "any"} onValueChange={(k) => set({ kind: k === "any" ? null : k })} options={KINDS} />
        <Input aria-label="Words to match" className="w-56" placeholder="Words to match (pattern)" value={v.pattern ?? ""} onChange={(e) => set({ pattern: e.target.value || null })} />
        <Select aria-label="Send to queue" className="w-52" value={v.queue} onValueChange={(k) => set({ queue: k })} options={queueOptions} />
        <Select aria-label="Priority" className="w-40" value={v.priority ?? "keep"} onValueChange={(k) => set({ priority: k === "keep" ? null : k })} options={priorityOptions} />
        <span className="ml-auto flex gap-1">
          <Button size="sm" variant="secondary" disabled={saveRule.pending || !v.name.trim() || (!v.kind && !v.pattern)} onClick={() => void storeRule(v)}>Save</Button>
          {!isDraft ? (
            <Button size="sm" variant="ghost" aria-label={`Remove ${v.name}`} disabled={saveRule.pending} onClick={() => void storeRule(v, true)}>
              <Trash2 aria-hidden="true" className="size-4" />
            </Button>
          ) : <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>}
        </span>
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      {saveQueue.error || saveRule.error ? <Banner tone="error" title={saveQueue.error ?? saveRule.error ?? ""} /> : null}
      <section aria-labelledby="queues-h" className={card}>
        <h2 id="queues-h" className="text-title-lg">Queues</h2>
        <p className="text-body-sm text-muted-foreground">Reply and resolve targets count support hours only, except for urgent cases.</p>
        <ul className="mt-3 flex flex-col">
          {data.queues.map((x) => {
            const v = q(x);
            const set = (patch: Partial<Queue>) => setQueues((all) => ({ ...all, [x.id]: { ...v, ...patch } }));
            return (
              <li key={x.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-border py-3 last:border-0">
                <Input aria-label={`Name of ${x.name}`} className="w-56" value={v.name} onChange={(e) => set({ name: e.target.value })} />
                <label className="flex items-center gap-2 text-body-sm whitespace-nowrap">First reply
                  <Input type="number" min={1} max={168} aria-label={`First reply hours for ${x.name}`} className="w-20" value={v.firstReplyHours} onChange={(e) => set({ firstReplyHours: Number(e.target.value) })} /> hours
                </label>
                <label className="flex items-center gap-2 text-body-sm whitespace-nowrap">Resolve
                  <Input type="number" min={1} max={720} aria-label={`Resolve hours for ${x.name}`} className="w-20" value={v.resolveHours} onChange={(e) => set({ resolveHours: Number(e.target.value) })} /> hours
                </label>
                <label className="flex min-h-11 items-center gap-2 text-body-sm whitespace-nowrap">
                  <input type="checkbox" className="size-4" checked={v.autoAssign} onChange={(e) => set({ autoAssign: e.target.checked })} /> Assign automatically
                </label>
                <label className="flex min-h-11 items-center gap-2 text-body-sm whitespace-nowrap">
                  <input type="checkbox" className="size-4" checked={v.supervisorOnly} onChange={(e) => set({ supervisorOnly: e.target.checked })} /> Supervisors only
                </label>
                <span className="ml-auto">
                  <Button size="sm" variant="secondary" disabled={saveQueue.pending || !queues[x.id]} onClick={() => void storeQueue(v)}>Save</Button>
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="rules-h" className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="rules-h" className="text-title-lg">Routing rules</h2>
            <p className="text-body-sm text-muted-foreground">
              The first matching rule picks the queue. Cases on the same booking as an open case, with legal words or from a restricted account go to triage first.
            </p>
          </div>
          <Button size="sm" onClick={() => setDraft({ name: "", kind: null, pattern: "", queue: "general", priority: null, position: data.rules.length + 1, enabled: true })}>
            <Plus aria-hidden="true" className="size-4" /> Add rule
          </Button>
        </div>
        <ul className="mt-3 flex flex-col" data-testid="routing-rules">
          {data.rules.map((x) => ruleRow(x, x.id!))}
          {draft ? ruleRow(draft, "draft", true) : null}
        </ul>
        <p className="mt-3 text-body-sm text-muted-foreground">Legal words sent to triage: <code>{data.triageWords}</code>. Change them in Platform configuration.</p>
      </section>
      <SavedReplies />
    </div>
  );
}

type SavedReply = { id: string; title: string; body: string };

/** Saved replies agents insert into a reply. {name} becomes the customer's first name. */
function SavedReplies() {
  const { data, error, refresh } = useStaffData<{ items: SavedReply[] }>("staff_saved_replies");
  const upsert = useStaffAction("staff_saved_reply_upsert");
  const [edit, setEdit] = useState<{ id: string | null; title: string; body: string } | null>(null);
  async function store() {
    if (!edit) return;
    if (await upsert.run({ p_id: edit.id, p_title: edit.title.trim(), p_body: edit.body.trim() })) {
      toast.success("Saved reply stored.");
      setEdit(null);
      await refresh();
    }
  }
  return (
    <section aria-labelledby="replies-h" className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="replies-h" className="text-title-lg">Saved replies</h2>
          <p className="text-body-sm text-muted-foreground">Agents pick these when they reply. Write <code>{"{name}"}</code> for the customer&apos;s first name.</p>
        </div>
        <Button size="sm" onClick={() => setEdit({ id: null, title: "", body: "" })}><Plus aria-hidden="true" className="size-4" /> Add reply</Button>
      </div>
      {error || upsert.error ? <Banner tone="error" title={error ?? upsert.error ?? ""} /> : null}
      <ul className="mt-3 flex flex-col divide-y divide-border">
        {(data?.items ?? []).map((r) => (
          <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <span className="min-w-0 flex-1">
              <span className="block text-label-lg">{r.title}</span>
              <span className="block text-body-sm text-muted-foreground">{r.body}</span>
            </span>
            <Button size="sm" variant="secondary" onClick={() => setEdit({ id: r.id, title: r.title, body: r.body })}>Edit</Button>
          </li>
        ))}
      </ul>
      {edit ? (
        <div className="mt-3 flex flex-col gap-2 rounded-lg border border-border p-4">
          <Input aria-label="Saved reply title" placeholder="Title" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
          <Textarea aria-label="Saved reply text" rows={4} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} />
          <span className="flex gap-2 self-end">
            <Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
            <Button disabled={!edit.title.trim() || !edit.body.trim() || upsert.pending} onClick={() => void store()}>Save reply</Button>
          </span>
        </div>
      ) : null}
    </section>
  );
}
