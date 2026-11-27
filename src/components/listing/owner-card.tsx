import { Star } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { ownerAvatarUrl, ownerDisplayName, type ListingDetail } from "@/lib/listing/detail";

const year = (iso: string) => new Date(iso).getUTCFullYear();

/** Public owner card: first name + last initial, city, member since. No contact details. */
export function OwnerCard({ owner }: { owner: NonNullable<ListingDetail["owner"]> }) {
  const name = ownerDisplayName(owner);
  return (
    <section
      aria-labelledby="owner-heading"
      className="flex items-center gap-4 rounded-lg border border-border bg-card p-4"
    >
      <Avatar name={name} src={ownerAvatarUrl(owner.avatarPath)} size="lg" decorative />
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 id="owner-heading" className="text-title-md text-foreground">
          Rented by {name}
        </h2>
        <p className="text-body-md text-muted-foreground">
          {owner.city ? `${owner.city} · ` : ""}Member since {year(owner.memberSince)}
        </p>
        <p className="flex items-center gap-1 text-label-md text-muted-foreground">
          <Star aria-hidden="true" className="size-4" />
          No reviews yet
        </p>
      </div>
    </section>
  );
}
