export const LEGAL_DOCS = ["terms", "privacy"] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];

const P = "[PLACEHOLDER] ";

/** Placeholder legal text, clearly marked. Counsel replaces it (see docs/launch-checklist.md). */
export const LEGAL: Record<LegalDoc, { title: string; sections: { heading: string; body: string }[] }> = {
  terms: {
    title: "Terms of service",
    sections: [
      { heading: "1. Who we are", body: `${P}YBuy is a marketplace where people rent items to each other. The legal entity, address and contact details go here.` },
      { heading: "2. Your account", body: `${P}One account can rent and own. You must give accurate information and keep your sign-in secure.` },
      { heading: "3. Renting and owning", body: `${P}Owners set listings and prices. Renters agree to return items on time and in the condition received. Fees, taxes, holds and refunds are shown before you pay.` },
      { heading: "4. Damage waiver and claims", body: `${P}The terms of the optional damage waiver, claim limits, evidence and response times go here.` },
      { heading: "5. Payments", body: `${P}Payments are processed by Stripe. Payout timing, chargebacks and balances owed go here.` },
      { heading: "6. Prohibited items and conduct", body: `${P}List of prohibited items and conduct.` },
      { heading: "7. Liability and disputes", body: `${P}Limits of liability, governing law and dispute resolution.` },
      { heading: "8. Changes", body: `${P}How and when these terms change.` },
    ],
  },
  privacy: {
    title: "Privacy policy",
    sections: [
      { heading: "1. What we collect", body: `${P}Account details (name, email, city and ZIP), listings and photos, messages, booking and payment records, and technical logs.` },
      { heading: "2. How we use it", body: `${P}To run the marketplace, process payments, prevent fraud, support you and meet legal duties.` },
      { heading: "3. Who we share it with", body: `${P}Payment processor (Stripe), email delivery (Resend), hosting (Vercel, Supabase) and the other party in a booking, as needed. Listing photos you upload are sent to an AI provider (OpenRouter and the provider of the model it uses) to draft the listing title and description. Addresses and places you type into address fields are sent to Google (Places) to suggest matches; we keep only the address you confirm and its Google place ID.` },
      { heading: "4. Location", body: `${P}Listings show an approximate area only. Exact addresses are shared only for a confirmed booking. We remember your search area and the last 3 areas you chose so you can switch back quickly. We keep only the city and ZIP.` },
      { heading: "5. Retention and deletion", body: `${P}You can delete your account in Account settings when nothing is open. We then anonymize your profile and keep financial and dispute records for the period required by law.` },
      { heading: "6. Your rights", body: `${P}How to request access, correction or deletion, by region.` },
      { heading: "7. Contact", body: `${P}Privacy contact details.` },
    ],
  },
};
