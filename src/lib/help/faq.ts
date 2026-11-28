/**
 * Help-center copy. Written without prices, fees or limits: those come from the server and are
 * shown where they apply (listing, review page, booking), so this text can't go stale.
 */
export type FaqSection = { id: string; title: string; items: { q: string; a: string }[] };

export const FAQ: FaqSection[] = [
  {
    id: "renting",
    title: "Renting",
    items: [
      {
        q: "How do I rent something?",
        a: "Find a listing, pick your dates and choose pickup or delivery if the owner offers it. You pay by card at checkout. Your booking is confirmed once the payment clears, not when you return from the payment page.",
      },
      {
        q: "What is the security hold?",
        a: "Before a handoff, your card is checked for a refundable hold. It is released after the owner has checked the item, unless there is a claim.",
      },
      {
        q: "Can I cancel?",
        a: "Yes. The refund depends on how close you are to the start date; you see the exact amount before you confirm the cancellation.",
      },
      {
        q: "What if I can't find what I need?",
        a: "Post an item request. Owners nearby can reply with a listing.",
      },
    ],
  },
  {
    id: "owning",
    title: "Owning and payouts",
    items: [
      {
        q: "How do I list an item?",
        a: "Switch to Owning, finish payout setup with Stripe, and add your listing. You can save drafts before payout setup is complete, but you can only publish after.",
      },
      {
        q: "When do I get paid?",
        a: "Payouts are sent to your Stripe account after the rental is handed over and any dispute window has passed. See Earnings for the status of each payout.",
      },
      {
        q: "How do auctions work?",
        a: "Auction items are pickup only. The highest bidder when the auction ends has a short time to pay.",
      },
    ],
  },
  {
    id: "safety",
    title: "Safety",
    items: [
      {
        q: "How should I do a handoff?",
        a: "Meet in a public place when you can, check the item together, and use the handoff PIN so both sides confirm. Take photos of the item's condition.",
      },
      {
        q: "Why can't I share a phone number in messages?",
        a: "Messages hide phone numbers so conversations stay on the platform, which helps if there is ever a dispute.",
      },
      {
        q: "Something went wrong with a booking.",
        a: "Open the booking and use Report a problem, or send us a message below.",
      },
    ],
  },
  {
    id: "security",
    title: "Account and security",
    items: [
      {
        q: "How do I sign in?",
        a: "With Google or with an email code. There are no passwords to remember.",
      },
      {
        q: "How do I delete my account?",
        a: "Go to Account settings. Deletion is blocked while you have open rentals, auctions, payouts, damage claims or unpaid balances. Otherwise we anonymize your profile; financial records are kept as the law requires.",
      },
    ],
  },
];
