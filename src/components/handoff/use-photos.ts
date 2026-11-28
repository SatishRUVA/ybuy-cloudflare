"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ImagePrepError, prepareListingPhoto, type ImageProblem } from "@/lib/images/compress";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";

export type HandoffPhoto = { path: string; preview: string };

const PROBLEMS: Record<ImageProblem | "upload", string> = {
  type: "Use a JPG, PNG or WebP photo.",
  too_large: "That photo is too big even after compressing. Try another one.",
  too_small: "That photo is too small.",
  unreadable: "We couldn't read that photo. Try another one.",
  upload: "The upload didn't finish. Check your connection and try again.",
};

// The handoff-photos bucket takes 3 MB WebP/JPEG/PNG; photos are shrunk in the browser first.
const LIMITS = { maxBytes: 3_000_000, minEdgePx: 200, acceptedTypes: ["image/jpeg", "image/png", "image/webp"] };

/**
 * Handoff photos: compressed in the browser, uploaded to `handoff-photos/<booking>/<id>.webp`
 * (only the two parties can read or write that folder) and passed to the server by path.
 */
export function usePhotos(bookingId: string, max: number, bucket: "handoff-photos" | "claim-evidence" = "handoff-photos") {
  const [photos, setPhotos] = useState<HandoffPhoto[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const previews = useRef<string[]>([]);

  useEffect(
    () => () => {
      for (const url of previews.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const add = useCallback(
    async (files: ArrayLike<File> | null) => {
      if (!files || files.length === 0) return;
      setProblem(null);
      setBusy(true);
      try {
        const supabase = await loadSupabaseBrowserClient();
        if (!supabase) throw new Error("upload");
        const room = Math.max(max - photos.length, 0);
        const added: HandoffPhoto[] = [];
        for (const file of Array.from(files).slice(0, room)) {
          const blob = await prepareListingPhoto(file, LIMITS, 1600);
          const path = `${bookingId}/${crypto.randomUUID()}.${blob.type === "image/jpeg" ? "jpg" : "webp"}`;
          const { error } = await supabase.storage
            .from(bucket)
            .upload(path, blob, { contentType: blob.type, cacheControl: "3600", upsert: false });
          if (error) throw new Error("upload");
          const preview = URL.createObjectURL(blob);
          previews.current.push(preview);
          added.push({ path, preview });
        }
        setPhotos((cur) => [...cur, ...added]);
        if (files.length > room) setProblem(`You can add up to ${max} photos.`);
      } catch (err) {
        setProblem(PROBLEMS[err instanceof ImagePrepError ? err.problem : "upload"]);
      } finally {
        setBusy(false);
      }
    },
    [bookingId, max, photos.length, bucket],
  );

  const remove = useCallback((path: string) => setPhotos((cur) => cur.filter((p) => p.path !== path)), []);
  const reset = useCallback(() => setPhotos([]), []);
  return { photos, busy, problem, add, remove, reset };
}
