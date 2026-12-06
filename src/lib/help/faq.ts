/**
 * Help-center copy. Written without prices, fees or limits: those come from the server and are
 * shown where they apply (listing, review page, booking), so this text can't go stale.
 */
export type FaqSection = { id: string; title: string; items: { id: string; q: string; a: string }[] };

export const FAQ: FaqSection[] = [
  {
    id: "renting",
    title: "Renting",
    items: [
      {
        id: "booking",
        q: "How do I rent something?",
        a: "Find a listing, pick your dates and choose pickup or delivery if the owner offers it. You pay by card at checkout. Your booking is confirmed once the payment clears, not when you return from the payment page.",
      },
      {
        id: "payments",
        q: "What is the security hold?",
        a: "Before a handoff, your card is checked for a refundable hold. It is released after the owner has checked the item, unless there is a claim.",
      },
      {
        id: "change-dates",
        q: "Can I change my booking dates?",
        a: "Open your booking to see the available change options. If you need help with a change, contact support.",
      },
      {
        id: "refund",
        q: "When will I get a refund?",
        a: "Refunds depend on the booking and its cancellation terms. Check your booking for its status or contact support.",
      },
      {
        id: "cancel",
        q: "Can I cancel?",
        a: "Yes. The refund depends on how close you are to the start date; you see the exact amount before you confirm the cancellation.",
      },
      {
        id: "listing",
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
        id: "photos",
        q: "How do I add listing photos?",
        a: "Add photos in the listing editor. The editor shows the current photo requirements.",
      },
      {
        id: "pricing",
        q: "How do I set my price?",
        a: "Set your rental price in the listing editor. Review the price and terms before publishing.",
      },
      {
        id: "listing",
        q: "How do I list an item?",
        a: "Switch to Owning and add your listing. You can publish before setting up payouts; connect your payout account before your first payout.",
      },
      {
        id: "payouts",
        q: "When do I get paid?",
        a: "Payouts are sent to your Stripe account after the rental is handed over and any dispute window has passed. See Earnings for the status of each payout.",
      },
      {
        id: "auctions",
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
        id: "handoff",
        q: "How should I do a handoff?",
        a: "Meet in a public place when you can, check the item together, and use the handoff PIN so both sides confirm. Take photos of the item's condition.",
      },
      {
        id: "message-phone",
        q: "Why can't I share a phone number in messages?",
        a: "Messages hide phone numbers so conversations stay on the platform, which helps if there is ever a dispute.",
      },
      {
        id: "pickup-problem",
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
        id: "account",
        q: "How do I sign in?",
        a: "With Google or with an email code. There are no passwords to remember.",
      },
      {
        id: "delete",
        q: "How do I delete my account?",
        a: "Go to Account settings. Deletion is blocked while you have open rentals, auctions, payouts, damage claims or unpaid balances. Otherwise we anonymize your profile; financial records are kept as the law requires.",
      },
    ],
  },
];
