/** Shapes returned by the staff support RPCs (staff_cases, staff_case_detail, staff_support_overview). */
export type CaseSummary = {
  id: string;
  publicCode: string | null;
  subject: string;
  kind: "contact" | "problem" | "callback";
  status: "open" | "waiting" | "resolved" | "closed";
  priority: "low" | "normal" | "high" | "urgent";
  queue: string;
  queueName: string;
  stream: "help" | "tech" | "disputes";
  assignee: string | null;
  assigneeName: string | null;
  mine: boolean;
  customerName: string;
  bookingId: string | null;
  bookingCode: string | null;
  triageReasons: string[];
  escalated: boolean;
  escalationReason: string | null;
  escalatedBy: string | null;
  createdAt: string;
  firstReplyAt: string | null;
  respondBy: string | null;
  resolveBy: string | null;
  waitingSince: string | null;
  lastCustomerAt: string | null;
  resolvedAt: string | null;
};

export type TeamMember = {
  userId: string;
  name: string;
  role?: string;
  roleLabel: string;
  available: boolean;
  capacity: number;
  load: number;
  onCall?: boolean;
};

export type Overview = {
  role: string;
  openNow: boolean;
  timeZone: string;
  onCall: string | null;
  streams: Array<{ id: "help" | "tech" | "disputes"; open: number; triage: number; overdue: number; resolved: number; disputesOpen: number }>;
  counts: { open: number; unassigned: number; overdue: number; mine: number; triage: number; escalated: number; approvals: number; satisfaction: number | null };
  queues: Array<{ id: string; name: string; team: string; open: number; overdue: number }>;
  attention: CaseSummary[];
  escalations: CaseSummary[];
  team: TeamMember[];
};

export type CaseMessage = { id: string; at: string; author: string; channel: "email" | "in_app" | "internal"; body: string };

export type CaseDetail = {
  case: CaseSummary;
  ticket: { id: string; tags?: string[]; customerId?: string | null };
  messages: CaseMessage[];
  customer: {
    id?: string | null;
    name: string;
    status: string | null;
    riskFlags: string[];
    recentBookings: Array<{ id: string; publicCode: string; title: string | null; status: string }>;
    moneySummary: string | null;
    otherTickets: number | null;
    profileRoute?: string | null;
  };
  booking: {
    id: string;
    publicCode: string | null;
    title: string | null;
    status: string;
    startDate: string;
    endDate: string;
    totalCents: number;
    ownerName: string;
    renterName: string;
  } | null;
  savedReplies: Array<{ id: string; title: string; body: string }>;
  queues: Array<{ id: string; name: string }>;
  staff: TeamMember[];
  role: string;
  refundLimitCents: number | null;
};

export const STREAM_LABEL: Record<CaseSummary["stream"], { title: string; detail: string }> = {
  help: { title: "Help and support", detail: "Questions, bookings, payments, payouts, call backs and safety" },
  tech: { title: "Tech issues", detail: "Bugs and app problems" },
  disputes: { title: "Disputes", detail: "Damage, refunds and late returns" },
};

export const PRIORITY_LABEL: Record<CaseSummary["priority"], string> = {
  low: "Low", normal: "Normal", high: "High", urgent: "Urgent",
};

export const STATUS_LABEL: Record<CaseSummary["status"], string> = {
  open: "Open", waiting: "Waiting on customer", resolved: "Resolved", closed: "Closed",
};
