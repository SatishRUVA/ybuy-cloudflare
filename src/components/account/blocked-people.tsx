"use client";

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Avatar } from "@/components/ui/avatar";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { apiCall, errorText } from "@/lib/api/call";
import { avatarUrl } from "@/lib/api/profile";
import { BlockedUsersSchema, type BlockedUsers } from "@/lib/safety/schema";

export function BlockedPeople() {
  const [people, setPeople] = useState<BlockedUsers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    let active = true;
    void apiCall<unknown>("/api/account/blocked").then(
      (data) => {
        const parsed = BlockedUsersSchema.safeParse(data);
        if (active && parsed.success) setPeople(parsed.data);
        else if (active) setError("Couldn't load blocked people. Reload to try again.");
      },
      (err: unknown) => { if (active) setError(errorText(err)); },
    );
    return () => { active = false; };
  }, []);

  async function unblock(id: string) {
    setPending(id);
    setError(null);
    try {
      await apiCall(`/api/users/${id}/block`, { method: "DELETE" });
      await queryClient.invalidateQueries({ queryKey: ["search", "results"] });
      setPeople((current) => current?.filter((person) => person.id !== id) ?? null);
      setOpen(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(null);
    }
  }

  return (
    <section id="blocked" aria-labelledby="blocked-heading" className="flex scroll-mt-20 flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <h2 id="blocked-heading" className="text-title-lg text-foreground">Blocked people</h2>
      <p className="text-body-md text-muted-foreground">You can&apos;t message or book with blocked people, and their listings and requests are hidden from search.</p>
      {error ? <Banner tone="error" title={error} /> : null}
      {!people && !error ? <p role="status">Loading blocked people...</p> : null}
      {people?.length === 0 ? <p>You haven&apos;t blocked anyone.</p> : null}
      {people?.map((person) => {
        const name = `${person.firstName ?? "Member"}${person.lastInitial ? ` ${person.lastInitial}.` : ""}`;
        return (
          <div key={person.id} className="flex flex-wrap items-center gap-3">
            <Avatar name={name} src={avatarUrl(person.avatarPath)} decorative />
            <span className="min-w-0 flex-1 text-body-md">{name}</span>
            <Dialog open={open === person.id} onOpenChange={(next) => setOpen(next ? person.id : null)}>
              <DialogTrigger asChild><Button variant="secondary">Unblock {name}</Button></DialogTrigger>
              <DialogContent title={`Unblock ${name}?`} footer={<>
                <DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose>
                <Button loading={pending === person.id} onClick={() => void unblock(person.id)}>Unblock</Button>
              </>}>
                <p className="text-title-md">What happens</p>
                <ul className="list-disc pl-5 text-body-md">
                  <li>Their listings and requests can appear in your search again.</li>
                  <li>You can contact each other unless they have also blocked you.</li>
                </ul>
              </DialogContent>
            </Dialog>
          </div>
        );
      })}
    </section>
  );
}
