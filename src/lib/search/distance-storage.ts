/** The distance last chosen in the hero or results filters, so the home badge can follow it. */
const KEY = "ybuy-search-distance";

export function storedDistance(): number | undefined {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return undefined;
    const miles = Number(raw);
    return Number.isFinite(miles) && miles > 0 ? miles : undefined;
  } catch {
    return undefined;
  }
}

export function rememberDistance(miles: number) {
  try {
    sessionStorage.setItem(KEY, String(miles));
  } catch {
    // Storage can be blocked; the badge then follows the current page's selection only.
  }
}
