import type { FaqSection } from "./faq";

export const SAFETY: FaqSection[] = [
  {
    id: "before-you-meet",
    title: "Before you meet",
    items: [{
      id: "plan",
      q: "Make a plan",
      a: "Arrange the handoff in the app and meet in a public place when you can.",
    }],
  },
  {
    id: "at-pickup",
    title: "At pickup",
    items: [{
      id: "check",
      q: "Check the item",
      a: "Check that the item works and matches the condition photos before sharing your handoff PIN.",
    }],
  },
  {
    id: "something-wrong",
    title: "If something goes wrong",
    items: [{
      id: "emergency",
      q: "Put safety first",
      a: "In an emergency, call 911 first. For a booking problem, open your booking and choose Report a problem, or contact support.",
    }],
  },
  {
    id: "protection",
    title: "How protection works",
    items: [
      {
        id: "payment",
        q: "Payments and holds",
        a: "You pay by card at checkout. Owners receive payouts through Stripe. A separate refundable card hold may be required before handoff.",
      },
      {
        id: "damage",
        q: "Damage protection",
        a: "Optional damage protection is offered for eligible items. When available, the booking quote includes its price, coverage and deductible. Damage claims can be accepted or disputed.",
      },
    ],
  },
  {
    id: "report-block",
    title: "Report or block someone",
    items: [{
      id: "people",
      q: "Choose what is right for you",
      a: "You can report or block someone from their profile. You cannot message or book with blocked people, and their listings and requests are hidden from search.",
    }],
  },
];
