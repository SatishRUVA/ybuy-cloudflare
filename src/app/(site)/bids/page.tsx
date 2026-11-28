import { redirect } from "next/navigation";

/** "Live bids" in the header: listings open to bids are a search filter, so send people there. */
export default function BidsPage(): never {
  redirect("/search?bidding=1");
}
