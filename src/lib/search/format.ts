const METERS_PER_MILE = 1609.344;

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const usdCents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** "$15" for whole dollars, "$15.50" otherwise. */
export function formatMoney(cents: number): string {
  return cents % 100 === 0 ? usd.format(cents / 100) : usdCents.format(cents / 100);
}

/** "$5.00": always shows cents (quote lines, so the math can be checked). */
export const formatCents = (cents: number) => usdCents.format(cents / 100);

/** Basis points as a percentage: 825 → "8.25%", 1000 → "10%". */
export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
}

export const formatDailyRate = (cents: number) => `${formatMoney(cents)}/day`;

/** "0.4 mi", "2.3 mi", "12 mi". */
export function formatDistance(meters: number): string {
  const miles = meters / METERS_PER_MILE;
  return miles < 10 ? `${miles.toFixed(1)} mi` : `${Math.round(miles)} mi`;
}
