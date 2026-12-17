/**
 * Demo cases for the staff apps, mirroring the prototypes' sample data (DSP-1187, CB-3311 …).
 * Seeded into the mock through /__mock/portal.
 */
const H = 3_600_000;
const at = (hours: number) => new Date(Date.now() + hours * H).toISOString();

export function staffDemoCases(agentId: string, otherAgentId?: string) {
  return [
    {
      id: "11111111-0000-4000-8000-000000001187", publicCode: "DSP-1187", caseType: "dispute", category: "Damage", channel: "app",
      subject: "Drill chuck slips after rental", customer: "Maya L.", customerSide: "owner", priority: "high", queue: "disputes",
      stage: "waiting_other", waitParty: "renter", waitUntil: at(13), assignee: agentId, firstReplyAt: at(-26), createdAt: at(-30),
      otherParty: { name: "Priya R.", side: "renter", phone: "•••-0142" }, phoneMasked: "•••-4821",
      bookingCode: "BK-55210", amountCents: 2500, caseTags: ["photos"],
      booking: { id: "b-55210", publicCode: "BK-55210", title: "Cordless drill with 2 batteries", area: "S 13th St, Omaha", status: "completed",
        startDate: "2026-12-03", endDate: "2026-12-05", renterPaidCents: 2640, ownerGetsCents: 2112, refundedCents: 0, waiver: false,
        itemValueCents: 30000, holdCents: 15000 },
      evidence: {
        photos: [
          { label: "Pickup condition", note: "Drill and case, chuck tight", by: "Maya L.", at: at(-80), count: 2 },
          { label: "Return review", note: "Chuck wobbles under load", by: "Maya L.", at: at(-31), count: 2 },
        ],
        thread: [
          { side: "owner", body: "Batteries are charged, see you at 5!", at: at(-81) },
          { side: "renter", body: "Got it, thanks Maya", at: at(-80) },
          { side: "renter", body: "Dropping off now", at: at(-32) },
        ],
        bookingEvents: [{ kind: "pickup_confirmed", at: at(-80) }, { kind: "returned", at: at(-31) }],
      },
      events: [
        { kind: "system", at: at(-30), body: "Maya L. (owner) filed a damage claim for $25.00 from the return check.", author: null },
        { kind: "customer", at: at(-30), body: "The chuck is loose and slips under load. It was fine before this rental.", side: "owner", author: "Maya L." },
        { kind: "system", at: at(-29), body: "Routed to Disputes & claims by rule: category Damage.", author: null },
        { kind: "staff", at: at(-26), body: "Hi Priya, Maya reported the drill chuck slips. Could you tell us how it worked for you and add any photos? Please reply by the deadline in this message.", toParty: "renter", author: "Priya Shah" },
      ],
    },
    {
      id: "11111111-0000-4000-8000-000000001061", publicCode: "CS-1061", caseType: "support", category: "Damage", channel: "app",
      subject: "Owner says I broke the drill, I didn’t", customer: "Priya R.", customerSide: "renter", queue: "disputes", stage: "new",
      bookingCode: "BK-55210", createdAt: at(-3), assignee: otherAgentId ?? null,
      message: "The chuck was already a bit loose when I picked it up. I don’t think I should pay.",
    },
    {
      id: "11111111-0000-4000-8000-000000003311", publicCode: "CB-3311", caseType: "callback", category: "Booking", channel: "help_chat", kind: "callback",
      subject: "Call back: can’t change pickup time", customer: "Jordan T.", customerSide: "renter", queue: "callbacks", stage: "new",
      assignee: agentId, createdAt: at(-1.5), phoneMasked: "•••-0177", bookingCode: "BK-55302",
      booking: { id: "b-55302", publicCode: "BK-55302", title: "Kayak with paddle and life vest", area: "S 10th St, Omaha", status: "confirmed",
        startDate: "2026-12-13", endDate: "2026-12-14", renterPaidCents: 5280, ownerGetsCents: 4224, refundedCents: 0, waiver: false,
        itemValueCents: 42000, holdCents: 15000 },
      events: [
        { kind: "system", at: at(-1.5), body: "Call back requested from the help chat. Support was closed, so the customer was told Monday 8–11 AM CT.", author: null },
        { kind: "customer", at: at(-1.5), body: "I need to move pickup from 3 PM to 6 PM but the app won’t let me.", side: "renter", author: "Jordan T." },
      ],
    },
    {
      id: "11111111-0000-4000-8000-000000001048", publicCode: "CS-1048", caseType: "support", category: "Account", channel: "app",
      subject: "How do I add a second unit?", customer: "Ana P.", customerSide: null, queue: "general", priority: "low",
      stage: "waiting_customer", waitParty: "customer", waitUntil: at(20), assignee: otherAgentId ?? null, firstReplyAt: at(-28), createdAt: at(-30),
      message: "I have two projectors. Do I need two listings?",
    },
    {
      id: "11111111-0000-4000-8000-000000001201", publicCode: "DSP-1201", caseType: "dispute", category: "Not as described", channel: "app",
      subject: "Pressure washer didn’t start", customer: "Ravi S.", customerSide: "renter", priority: "high", queue: "disputes",
      stage: "under_review", assignee: otherAgentId ?? null, firstReplyAt: at(-48), createdAt: at(-52), amountCents: 6160,
      otherParty: { name: "Sam K.", side: "owner" }, bookingCode: "BK-55011",
      message: "The washer wouldn’t build pressure at all. I returned it the same day and want a full refund.",
    },
  ];
}
