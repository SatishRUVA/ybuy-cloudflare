export type GazetteerRow = { zip: string; lat: number; lng: number };
export function parseGazetteer(text: string): { rows: GazetteerRow[]; skipped: number };
