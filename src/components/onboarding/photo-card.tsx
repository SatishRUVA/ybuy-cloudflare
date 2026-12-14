"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Camera, CircleAlert, CircleCheck } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { avatarUrl, uploadAvatar } from "@/lib/api/profile";
import type { AppConfig } from "@/lib/api/schemas/config";
import type { Profile } from "@/lib/api/schemas/profile";
import { ImagePrepError, prepareSquarePhoto, type ImageProblem } from "@/lib/images/compress";
import { queryKeys } from "@/lib/queries/keys";

function problemMessage(problem: ImageProblem | "upload", limits: AppConfig["avatar"]): string {
  const mb = Math.round(limits.maxInputBytes / (1024 * 1024));
  switch (problem) {
    case "type":
      return "Use a JPG, PNG or WebP photo.";
    case "too_large":
      return `Choose a photo under ${mb} MB.`;
    case "too_small":
      return `Choose a photo at least ${limits.minEdgePx} × ${limits.minEdgePx} pixels.`;
    case "unreadable":
      return "We couldn't read that photo. Try another one.";
    case "upload":
      return "The upload didn't finish. Check your connection and try again.";
  }
}

/** Profile photo (screen 00b). One photo, compressed in the browser, then uploaded. */
export function PhotoCard({
  profile,
  name,
  limits,
}: {
  profile: Profile;
  name: string;
  limits: AppConfig["avatar"];
}) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const statusId = useId();
  const [problem, setProblem] = useState<ImageProblem | "upload" | null>(null);
  const [preparing, setPreparing] = useState(false);

  const upload = useMutation({
    mutationFn: uploadAvatar,
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.myProfile, updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.viewer });
    },
    onError: () => setProblem("upload"),
  });

  async function onFile(file: File | undefined) {
    if (!file) return;
    setProblem(null);
    setPreparing(true);
    try {
      const photo = await prepareSquarePhoto(file, limits);
      upload.mutate(photo);
    } catch (err) {
      setProblem(err instanceof ImagePrepError ? err.problem : "unreadable");
    } finally {
      setPreparing(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  const busy = preparing || upload.isPending;
  const has = Boolean(profile.avatarPath);
  return (
    <section
      aria-labelledby="photo-title"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5"
    >
      <div className="flex flex-wrap items-center gap-4">
        <Avatar
          name={name || "Your photo"}
          src={avatarUrl(profile.avatarPath)}
          size="lg"
          className={has ? "ring-2 ring-primary" : undefined}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="photo-title" className="text-title-md text-foreground">
              Profile photo
            </h2>
            {has ? (
              <StatusPill tone="success" icon={CircleCheck}>
                Added
              </StatusPill>
            ) : (
              <StatusPill tone="neutral" icon={Camera}>
                Recommended
              </StatusPill>
            )}
          </div>
          <p className="text-body-md text-muted-foreground">
            A clear face photo helps neighbors recognize you at handoff.
          </p>
        </div>
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept={limits.acceptedTypes.join(",")}
          className="sr-only"
          tabIndex={-1}
          aria-label="Upload profile photo"
          aria-describedby={statusId}
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
        <Button
          variant="secondary"
          className="w-full sm:w-auto"
          onClick={() => inputRef.current?.click()}
          loading={busy}
          aria-describedby={statusId}
        >
          {busy ? (preparing ? "Preparing…" : "Uploading…") : has ? "Change photo" : "Add photo"}
        </Button>
      </div>
      <p id={statusId} role="status" className="text-body-md">
        {problem ? (
          <span className="flex items-start gap-1.5 text-destructive-foreground">
            <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {problemMessage(problem, limits)}
          </span>
        ) : upload.isSuccess ? (
          <span className="text-success-foreground">Photo saved.</span>
        ) : null}
      </p>
    </section>
  );
}
