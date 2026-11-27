/**
 * Browser-side photo preparation (decision 16): validate, centre-crop to a square, resize and
 * re-encode as WebP before upload, so storage holds ~50–150 KB instead of multi-MB originals.
 */
export type ImageLimits = {
  maxInputBytes: number;
  minEdgePx: number;
  outputPx: number;
  acceptedTypes: string[];
};

export type ImageProblem = "type" | "too_large" | "too_small" | "unreadable";

export class ImagePrepError extends Error {
  constructor(public readonly problem: ImageProblem) {
    super(problem);
    this.name = "ImagePrepError";
  }
}

/** Cheap checks before decoding. */
export function checkFile(
  file: { type: string; size: number },
  limits: ImageLimits,
): ImageProblem | null {
  if (!limits.acceptedTypes.includes(file.type)) return "type";
  if (file.size > limits.maxInputBytes) return "too_large";
  return null;
}

/** Largest centred square inside a w×h image. */
export function centreSquare(
  width: number,
  height: number,
): { sx: number; sy: number; size: number } {
  const size = Math.min(width, height);
  return { sx: Math.round((width - size) / 2), sy: Math.round((height - size) / 2), size };
}

/** Output edge: never upscale beyond the source. */
export function outputEdge(sourceEdge: number, target: number): number {
  return Math.min(sourceEdge, target);
}

async function encode(canvas: HTMLCanvasElement, quality = 0.85): Promise<Blob> {
  const toBlob = (type: string, q: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, q));
  // Some older Safari versions can't encode WebP and silently return PNG; fall back to JPEG.
  const webp = await toBlob("image/webp", quality);
  if (webp && webp.type === "image/webp") return webp;
  const jpeg = await toBlob("image/jpeg", quality);
  if (!jpeg) throw new ImagePrepError("unreadable");
  return jpeg;
}

/** Validates and compresses a profile photo to a square WebP (JPEG fallback). */
export async function prepareSquarePhoto(file: File, limits: ImageLimits): Promise<Blob> {
  const early = checkFile(file, limits);
  if (early) throw new ImagePrepError(early);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new ImagePrepError("unreadable");
  }
  try {
    if (Math.min(bitmap.width, bitmap.height) < limits.minEdgePx)
      throw new ImagePrepError("too_small");
    const { sx, sy, size } = centreSquare(bitmap.width, bitmap.height);
    const edge = outputEdge(size, limits.outputPx);
    const canvas = document.createElement("canvas");
    canvas.width = edge;
    canvas.height = edge;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ImagePrepError("unreadable");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, sx, sy, size, size, 0, 0, edge, edge);
    return await encode(canvas);
  } finally {
    bitmap.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Listing photos. The server caps each stored photo at `maxBytes` (platform_config.max_photo_bytes,
// 3 MB). Phone originals are often 3–12 MB, so the ORIGINAL is never size-checked: it is resized
// and re-encoded first, aiming for a third of the cap, and only the result must fit the cap.
// ---------------------------------------------------------------------------------------------

export type ListingPhotoLimits = { maxBytes: number; minEdgePx: number; acceptedTypes: string[] };

/** Compression goal: a third of the server cap (about 1 MB for 3 MB), well clear of the limit. */
export function compressionTarget(maxBytes: number): number {
  return Math.floor(maxBytes / 3);
}

/** [scale, quality] attempts, gentlest first. Scale is relative to the fitted long edge. */
const BUDGET_STEPS: ReadonlyArray<readonly [number, number]> = [
  [1, 0.85],
  [1, 0.75],
  [1, 0.65],
  [0.75, 0.7],
  [0.5, 0.7],
];

/**
 * Re-encodes until the result is at or under the target. If no attempt reaches the target, the
 * smallest result is used when it still fits the hard cap; otherwise the photo is rejected.
 */
export async function encodeWithinBudget(
  encodeAt: (scale: number, quality: number) => Promise<Blob>,
  maxBytes: number,
): Promise<Blob> {
  const target = compressionTarget(maxBytes);
  let smallest: Blob | null = null;
  for (const [scale, quality] of BUDGET_STEPS) {
    const blob = await encodeAt(scale, quality);
    if (blob.size <= target) return blob;
    if (!smallest || blob.size < smallest.size) smallest = blob;
  }
  if (smallest && smallest.size <= maxBytes) return smallest;
  throw new ImagePrepError("too_large");
}

/** Type check only: the original's size doesn't matter, the compressed result does. */
export function checkListingFile(
  file: { type: string },
  limits: ListingPhotoLimits,
): ImageProblem | null {
  return limits.acceptedTypes.includes(file.type) ? null : "type";
}

/** Scale that fits the long edge into `longEdgePx` (never upscales). */
export function fitScale(width: number, height: number, longEdgePx: number): number {
  return Math.min(1, longEdgePx / Math.max(width, height));
}

/**
 * Validates and compresses a listing photo (aspect ratio kept) to WebP (JPEG fallback) within the
 * upload budget. `longEdgePx` defaults to the largest stored variant (see variants.ts).
 */
export async function prepareListingPhoto(
  file: File,
  limits: ListingPhotoLimits,
  longEdgePx = 1280,
): Promise<Blob> {
  const early = checkListingFile(file, limits);
  if (early) throw new ImagePrepError(early);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new ImagePrepError("unreadable");
  }
  try {
    if (Math.min(bitmap.width, bitmap.height) < limits.minEdgePx)
      throw new ImagePrepError("too_small");
    const fit = fitScale(bitmap.width, bitmap.height, longEdgePx);
    return await encodeWithinBudget(async (scale, quality) => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * fit * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * fit * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new ImagePrepError("unreadable");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return encode(canvas, quality);
    }, limits.maxBytes);
  } finally {
    bitmap.close();
  }
}
