"use client";

import { HandHelping } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { apiCall, errorText } from "@/lib/api/call";
import { useSearchOptions } from "@/lib/queries/use-search";
import type { MyRequest, NearbyRequest } from "@/lib/requests/schema";
import { formatCalendarDate } from "@/lib/time/format";
import { LocalTime } from "@/components/ui/local-time";

const card = "flex flex-col gap-2 rounded-lg border border-border bg-card p-4";
/** Needed-from/to are calendar dates; expiry is an instant, shown via <LocalTime>. */
const day = (ymd: string) => formatCalendarDate(ymd, { year: true });

function Needed({ from, to }: { from: string | null; to: string | null }) {
  if (!from && !to) return null;
  return (
    <p className="text-label-md text-muted-foreground">
      Needed {from ? day(from) : ""}
      {to ? ` to ${day(to)}` : ""}
    </p>
  );
}

function PostForm({ onPosted }: { onPosted: () => void }) {
  const options = useSearchOptions();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [zip, setZip] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      await apiCall("/api/requests", {
        body: {
          title,
          description: description || undefined,
          category: category || undefined,
          zip: zip || undefined,
        },
      });
      setTitle("");
      setDescription("");
      setCategory("");
      onPosted();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className={card} aria-label="Post a request">
      <h2 className="text-title-md text-foreground">Ask for an item</h2>
      {error ? <Banner tone="error" title={error} /> : null}
      <FormField label="What do you need?" required>
        {(c) => <Input {...c} value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />}
      </FormField>
      <FormField label="Details" optional hint="Dates, size, anything that helps. Don't share phone numbers; use messages after a booking.">
        {(c) => <Textarea {...c} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />}
      </FormField>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Category" optional>
          {(c) => (
            <Combobox
              {...c}
              value={category}
              onValueChange={setCategory}
              placeholder="Any"
              searchPlaceholder="Search categories"
              options={[
                { value: "", label: "Any" },
                ...(options.data?.categories.map((cat) => ({ value: cat.slug, label: cat.name })) ?? []),
              ]}
            />
          )}
        </FormField>
        <FormField label="ZIP code" optional hint="Defaults to your profile ZIP.">
          {(c) => <Input {...c} value={zip} inputMode="numeric" maxLength={5} onChange={(e) => setZip(e.target.value)} />}
        </FormField>
      </div>
      <Button type="submit" className="self-start" disabled={pending || title.trim().length < 3}>
        {pending ? "Posting…" : "Post request"}
      </Button>
    </form>
  );
}

function ReplyForm({
  request,
  listings,
  onDone,
}: {
  request: NearbyRequest;
  listings: { id: string; title: string }[];
  onDone: () => void;
}) {
  const [listingId, setListingId] = useState(listings[0]?.id ?? "");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  if (listings.length === 0) {
    return (
      <p className="text-body-md text-muted-foreground">
        Publish a listing first, then you can reply. <Link href="/owner/listings/new" className="text-primary hover:underline">List an item</Link>
      </p>
    );
  }
  async function submit() {
    setPending(true);
    setError(null);
    try {
      await apiCall(`/api/requests/${request.id}/reply`, { body: { listingId, message: message || undefined } });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      {error ? <Banner tone="error" title={error} /> : null}
      <FormField label="Your listing">
        {(c) => (
          <Select
            {...c}
            value={listingId}
            onValueChange={setListingId}
            options={listings.map((l) => ({ value: l.id, label: l.title }))}
          />
        )}
      </FormField>
      <FormField label="Message" optional>
        {(c) => <Textarea {...c} rows={2} value={message} onChange={(e) => setMessage(e.target.value)} />}
      </FormField>
      <Button className="self-start" disabled={pending || !listingId} onClick={() => void submit()}>
        {pending ? "Sending…" : "Send reply"}
      </Button>
    </div>
  );
}

function Nearby({ listings }: { listings: { id: string; title: string }[] }) {
  const [items, setItems] = useState<NearbyRequest[] | null>(null);
  const [radius, setRadius] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await apiCall<{ items: NearbyRequest[]; radiusMiles: number }>("/api/requests?scope=nearby");
      setItems(r.items);
      setRadius(r.radiusMiles);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (error) return <Banner tone="error" title={error} />;
  if (!items) return <p className="text-body-md text-muted-foreground">Loading…</p>;
  if (items.length === 0) {
    return <EmptyState icon={HandHelping} title="No requests nearby" description={`Open requests within ${radius} miles show up here.`} />;
  }
  return (
    <ul className="flex flex-col gap-3" data-testid="nearby-requests">
      {items.map((r) => (
        <li key={r.id} className={card}>
          <h3 className="text-title-md text-foreground">{r.title}</h3>
          <p className="text-label-md text-muted-foreground">
            {r.requesterName} · {r.miles} mi{r.category ? ` · ${r.category}` : ""} · expires <LocalTime iso={r.expiresAt} variant="date" year />
          </p>
          <Needed from={r.neededFrom} to={r.neededTo} />
          {r.description ? <p className="text-body-md whitespace-pre-line text-foreground">{r.description}</p> : null}
          {r.replied ? (
            <p className="text-label-lg text-muted-foreground">You replied</p>
          ) : open === r.id ? (
            <ReplyForm
              request={r}
              listings={listings}
              onDone={() => {
                setOpen(null);
                void load();
              }}
            />
          ) : (
            <Button variant="secondary" size="sm" className="self-start" onClick={() => setOpen(r.id)}>
              Reply with a listing
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Mine({ refreshKey }: { refreshKey: number }) {
  const [items, setItems] = useState<MyRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setItems((await apiCall<{ items: MyRequest[] }>("/api/requests?scope=mine")).items);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  async function close(id: string) {
    try {
      await apiCall(`/api/requests/${id}/close`, { method: "POST", body: {} });
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }
  if (!items) return error ? <Banner tone="error" title={error} /> : <p className="text-body-md text-muted-foreground">Loading…</p>;
  return (
    <div className="flex flex-col gap-3">
      {error ? <Banner tone="error" title={error} /> : null}
      {items.length === 0 ? (
        <EmptyState icon={HandHelping} title="No requests yet" description="Post one above and owners nearby can reply." />
      ) : (
        <ul className="flex flex-col gap-3" data-testid="my-requests">
          {items.map((r) => (
            <li key={r.id} className={card}>
              <h3 className="text-title-md text-foreground">{r.title}</h3>
              <p className="text-label-md text-muted-foreground">
                {r.status === "open" ? <LocalTime iso={r.expiresAt} variant="date" year prefix="Open until " /> : r.status === "expired" ? "Expired" : "Closed"}
                {` · ${r.replies.length} repl${r.replies.length === 1 ? "y" : "ies"}`}
              </p>
              <Needed from={r.neededFrom} to={r.neededTo} />
              {r.replies.map((p) => (
                <div key={p.id} className="rounded-md bg-surface-high p-3">
                  <p className="text-label-lg text-foreground">
                    {p.ownerName} ·{" "}
                    <Link href={`/listings/${p.listingId}`} className="text-primary hover:underline">
                      {p.listingTitle}
                    </Link>
                  </p>
                  {p.message ? <p className="text-body-md text-muted-foreground">{p.message}</p> : null}
                </div>
              ))}
              {r.status === "open" ? (
                <Button variant="secondary" size="sm" className="self-start" onClick={() => void close(r.id)}>
                  Close request
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function RequestsView({
  listings,
  initialTab,
}: {
  listings: { id: string; title: string }[];
  initialTab: "nearby" | "mine";
}) {
  const [tab, setTab] = useState<string>(initialTab);
  const [refreshKey, setRefreshKey] = useState(0);
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="Requests">
        <TabsTrigger value="nearby">Near you</TabsTrigger>
        <TabsTrigger value="mine">My requests</TabsTrigger>
      </TabsList>
      <TabsContent value="nearby" className="pt-4">
        <Nearby listings={listings} />
      </TabsContent>
      <TabsContent value="mine" className="flex flex-col gap-4 pt-4">
        <PostForm onPosted={() => setRefreshKey((k) => k + 1)} />
        <Mine refreshKey={refreshKey} />
      </TabsContent>
    </Tabs>
  );
}
