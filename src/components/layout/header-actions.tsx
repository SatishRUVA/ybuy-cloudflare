"use client";

import { Bell, CircleDollarSign, MessageCircle, Plus } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Viewer } from "@/lib/api/schemas/viewer";
import { signInUrl } from "@/lib/auth/redirect";
import { PAY_NOW_URL } from "@/lib/payments/pay-now";
import { formatCents } from "@/lib/search/format";
import { UserMenu } from "./user-menu";
import { PointsBalance } from "@/components/account/points-balance";

const LIST_ITEM_HREF = "/owner/listings/new";

function unreadLabel(name: string, n: number) {
  return n > 0 ? `${name}, ${n} unread` : name;
}

/**
 * Right side of the header. `viewer` undefined = loading: fixed-size skeletons keep the layout
 * stable (no shift when the session resolves).
 */
export function HeaderActions({ viewer }: { viewer: Viewer | undefined }) {
  const pathname = usePathname();
  if (!viewer) {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label="Loading account"
        className="flex items-center gap-2"
      >
        <Skeleton className="size-11 rounded-full" />
        <Skeleton className="hidden h-11 w-32 sm:block" />
        <Skeleton className="h-11 w-11 rounded-full sm:w-20" />
      </div>
    );
  }

  if (viewer.status === "signed-out") {
    return (
      <div className="flex items-center gap-2">
        <Button asChild variant="accent" size="sm" className="hidden sm:inline-flex">
          <Link href={signInUrl(LIST_ITEM_HREF)}>
            <Plus aria-hidden="true" />
            List item
          </Link>
        </Button>
        <Button asChild size="sm">
          <Link href={signInUrl(pathname)}>Sign in</Link>
        </Button>
      </div>
    );
  }

  const { messages, notifications } = viewer.unread;
  const due = viewer.unpaidBalanceCents;
  return (
    <div className="flex items-center gap-2">
      <Link href="/account" prefetch={false} className="hidden rounded-full hover:bg-selected sm:inline-flex">
        <PointsBalance userId={viewer.user.id} compact />
      </Link>
      {due > 0 ? (
        <Link
          href={PAY_NOW_URL}
          prefetch={false}
          data-testid="balance-due-badge"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-warning bg-warning-container px-3 text-label-lg text-warning-foreground hover:underline"
        >
          <CircleDollarSign aria-hidden="true" className="size-4" />
          <span className="tabular-nums">{formatCents(due)}</span>
          <span className="sr-only"> unpaid balance. Pay now</span>
          <span aria-hidden="true" className="hidden sm:inline">due</span>
        </Link>
      ) : null}
      <IconButton
        href="/messages"
        prefetch={false}
        icon={MessageCircle}
        label={unreadLabel("Messages", messages)}
        badgeCount={messages}
        className="lg:hidden"
      />
      <IconButton
        href="/notifications"
        prefetch={false}
        icon={Bell}
        label={unreadLabel("Notifications", notifications)}
        badgeCount={notifications}
      />
      <Button asChild variant="accent" size="sm" className="hidden sm:inline-flex">
        <Link href={LIST_ITEM_HREF} prefetch={false}>
          <Plus aria-hidden="true" />
          List item
        </Link>
      </Button>
      <UserMenu viewer={viewer} />
    </div>
  );
}
