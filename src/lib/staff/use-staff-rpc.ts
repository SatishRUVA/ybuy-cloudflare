"use client";

import { useCallback } from "react";
import { toast } from "sonner";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { StaffRpcError, callStaffRpc } from "@/lib/supabase/rpc";

/** Plain-language messages for staff refusals (the server decides; this only words it). */
const MESSAGES: Record<string, string> = {
  forbidden: "You don’t have access to do that.",
  not_assigned: "Take the case first. Only the person working a case can change it.",
  reason_required: "Add a reason. It’s kept in the activity log.",
  reauth_required: "Confirm it’s you: sign in again with your authenticator code, then retry.",
  mfa_required: "Finish signing in with your authenticator app first.",
  case_closed: "This case is closed. Reopen it first.",
  decision_required: "Record a decision before you resolve a dispute.",
  over_cap: "That amount is over the cap for this outcome.",
  invalid_decision: "Check the outcome, amount, reason code and the reason shown to both sides.",
  invalid_request: "Something in that request isn’t right. Check the fields and try again.",
  invalid_queue: "Pick a queue you can send cases to.",
  invalid_assignee: "That person isn’t active staff.",
  wrong_app: "This page belongs to a different staff app.",
  invalid_view: "That view isn’t available to you.",
  legal_hold: "This case is on legal hold. A supervisor has to take it off first.",
  not_found: "We couldn’t find that. Check the code and try again.",
  over_limit: "This is above your limit. Ask Leadership.",
  no_room: "That’s more than is left to refund on this booking.",
  no_booking: "That case has no paid booking to refund.",
  already_queued: "A refund of this kind is already on its way for this booking.",
  invalid_state: "That was already changed. Reload the page to see where it stands.",
  open_dispute: "A chargeback is still open on this booking, so the payout stays paused.",
  past_due: "The deadline has passed. Stripe no longer accepts a response.",
  evidence_unavailable: "Some of that evidence isn’t available. Reload and try again.",
  already_asked: "The owner was asked in the last day.",
  already_pending: "A request for this account is already waiting for approval.",
  no_change: "Nothing changed.",
  needs_admin: "This is above your limit. Only an Admin can decide it.",
  own_request: "You can’t decide your own request.",
  own_decision: "You made the original decision, so someone else has to decide this appeal.",
  not_pending: "That was already decided. Reload the page to see where it stands.",
  reason_or_code_required: "Add a reason. It’s kept in the activity log.",
  invalid_money_request: "That refund can’t be made any more. Check the booking.",
  queue_failed: "The decision was saved but the refund couldn’t be queued. Tell an Admin.",
  user_not_found: "No YBuy account uses that email yet. Ask them to sign up first, then invite them.",
  already_staff: "That person is already on the staff.",
  org_loop: "That would make a loop in the org chart.",
  last_admin: "There has to be at least one Admin with access.",
  required_message: "Required messages always send. They can’t be turned off.",
};

export function staffErrorMessage(e: unknown): string {
  if (e instanceof StaffRpcError) {
    const capLabel = (e.payload as { capLabel?: string } | undefined)?.capLabel;
    if (e.code === "over_cap" && capLabel) return `That amount is more than ${capLabel}.`;
    return MESSAGES[e.code] ?? "That didn’t work. Try again, and tell a supervisor if it keeps happening.";
  }
  return "That didn’t work. Check your connection and try again.";
}

export function useStaffRpc() {
  return useCallback(async <T,>(rpc: string, args: Record<string, unknown> = {}, opts: { quiet?: boolean } = {}): Promise<T | null> => {
    const client = getSupabaseBrowserClient();
    if (!client) {
      if (!opts.quiet) toast.error("Can’t reach YBuy right now.");
      return null;
    }
    try {
      return await callStaffRpc<T>(client, rpc, args);
    } catch (e) {
      if (!opts.quiet) toast.error(staffErrorMessage(e));
      return null;
    }
  }, []);
}
