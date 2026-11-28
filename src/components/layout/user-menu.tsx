"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  CircleCheck,
  Heart,
  LifeBuoy,
  LogOut,
  Menu,
  MessageCircle,
  Settings,
  Store,
  UserRound,
  ShoppingBag,
} from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { Avatar } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { signOut } from "@/lib/api/auth";
import type { SignedInViewer } from "@/lib/api/schemas/viewer";
import { queryKeys } from "@/lib/queries/keys";
import { useSwitchAccountMode } from "@/lib/queries/use-account-mode";

export function UserMenu({ viewer }: { viewer: SignedInViewer }) {
  const queryClient = useQueryClient();
  const switchMode = useSwitchAccountMode();
  const mode = viewer.mode;

  async function handleSignOut() {
    try {
      await signOut();
      queryClient.removeQueries({ queryKey: queryKeys.myProfile });
      await queryClient.invalidateQueries({ queryKey: queryKeys.viewer });
      window.location.assign("/"); // full reload drops any cached signed-in RSC payloads
    } catch {
      toast.error("We couldn't sign you out. Please try again.");
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-border bg-card p-1 transition-colors hover:border-primary data-[state=open]:border-primary sm:pr-3 sm:pl-1.5">
        <Avatar name={viewer.user.displayName} src={viewer.user.avatarUrl} size="sm" decorative />
        <Menu aria-hidden="true" className="hidden size-5 text-muted-foreground sm:block" />
        <span className="sr-only">Account menu, {viewer.user.displayName}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuLabel className="flex items-center gap-3">
          <Avatar name={viewer.user.displayName} src={viewer.user.avatarUrl} size="md" decorative />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-title-md text-foreground">
              {viewer.user.displayName}
            </span>
            <span className="text-body-md text-muted-foreground">
              {mode === "owning" ? "Owning" : "Renting"} mode
            </span>
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup aria-label="Switch mode">
          <DropdownMenuItem
            aria-current={mode === "renting" ? "true" : undefined}
            onSelect={() => mode !== "renting" && switchMode.mutate("renting")}
          >
            <ShoppingBag aria-hidden="true" />
            <span className="flex-1">Renting</span>
            {mode === "renting" ? (
              <CircleCheck aria-label="Current mode" className="text-primary!" />
            ) : null}
          </DropdownMenuItem>
          <DropdownMenuItem
            aria-current={mode === "owning" ? "true" : undefined}
            onSelect={() => mode !== "owning" && switchMode.mutate("owning")}
          >
            <Store aria-hidden="true" />
            <span className="flex-1">Owning</span>
            {mode === "owning" ? (
              <CircleCheck aria-label="Current mode" className="text-primary!" />
            ) : null}
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/account">
            <UserRound aria-hidden="true" />
            Account
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="lg:hidden">
          <Link href="/messages">
            <MessageCircle aria-hidden="true" />
            Messages
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/wishlist">
            <Heart aria-hidden="true" />
            Wishlist
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/notifications">
            <Bell aria-hidden="true" />
            Notifications
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/account">
            <Settings aria-hidden="true" />
            Account settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/help">
            <LifeBuoy aria-hidden="true" />
            Help &amp; safety
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={handleSignOut}>
          <LogOut aria-hidden="true" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
