/** Shapes returned by staff_cases and staff_case_detail (supabase/migrations/…151100_staff_apps.sql). */

export type CaseRef = { id: string; publicCode: string | null; subject: string; stage?: string; customerName?: string | null };

export type StaffCase = {
  id: string;
  publicCode: string | null;
  subject: string;
  kind: string;
  caseType: string;
  category: string | null;
  channel: string;
  stage: string;
  status: string;
  priority: string;
  queue: string;
  queueName: string | null;
  team: string | null;
  stream: string | null;
  assignee: string | null;
  assigneeName: string | null;
  mine: boolean;
  customerId: string | null;
  customerName: string | null;
  customerSide: "renter" | "owner" | null;
  otherPartyName: string | null;
  bookingId: string | null;
  bookingCode: string | null;
  tags: string[];
  amountCents: number | null;
  triageReasons: string[];
  escalated: boolean;
  escalationReason: string | null;
  escalatedBy: string | null;
  waitUntil: string | null;
  waitParty: string | null;
  callAttempts: number;
  legalHold: boolean;
  mergedInto: string | null;
  linked: CaseRef[];
  sameBooking: CaseRef[];
  disputeId: string | null;
  resolution: string | null;
  decision: {
    outcome: string; amountCents: number; reasonCode?: string; note?: string; by?: string; at?: string; state: "pending" | "done";
  } | null;
  appealUntil: string | null;
  appeal: { by?: string; byName?: string; reason?: string; at?: string } | null;
  createdAt: string;
  firstReplyAt: string | null;
  respondBy: string | null;
  resolveBy: string | null;
  waitingSince: string | null;
  lastCustomerAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
};

export type CaseEvent = {
  kind: "customer" | "staff" | "note" | "system";
  at: string;
  body: string;
  side?: "renter" | "owner" | "customer" | null;
  toParty?: string | null;
  author: string | null;
};

export type CasePerson = {
  id: string;
  name: string | null;
  side: "renter" | "owner" | "customer";
  phoneVerified: boolean;
  phone: string | null;
  contactMasked: boolean;
  otherCases: number;
  status: string;
  warned: boolean;
  payoutsBlocked: boolean;
  listingsHidden: boolean;
  idCheck: boolean;
  idVerified: boolean;
  pending: { changes: string[]; by: string | null; byId: string } | null;
};

export type CaseDetail = {
  case: StaffCase;
  events: CaseEvent[];
  evidence: {
    photos: Array<{ label: string; note: string | null; by: string | null; at: string; count: number }>;
    thread: Array<{ side: "renter" | "owner"; body: string; at: string }>;
    bookingEvents: Array<{ kind: string; at: string }>;
  } | null;
  related: Array<CaseRef & { createdAt: string; sameBooking: boolean }>;
  people: CasePerson[];
  booking: {
    id: string; publicCode: string | null; title: string | null; area: string | null; status: string;
    startDate: string; endDate: string; renterPaidCents: number | null; ownerGetsCents: number | null;
    refundedCents: number; waiver: boolean; itemValueCents: number | null; holdCents: number | null;
  } | null;
  queues: Array<{ id: string; name: string; team: string; supervisorOnly: boolean }>;
  staff: Array<{ userId: string; name: string | null; roleLabel: string; team: string; available: boolean; load: number; capacity: number }>;
  savedReplies: Array<{ id: string; title: string; body: string; followUp: "none" | "wait" | "resolve" }>;
  categories: string[];
  role: "agent" | "admin" | "super_admin";
  team: string;
  canApprove: boolean;
  refundLimitCents: number | null;
  settings: { appealDays: number; reminderHours: number; noResponse: string; autoCloseDays: number };
};

export type CaseCounts = Record<"all_open" | "mine" | "overdue" | "high" | "waiting" | "resolved" | "unassigned", number>;
