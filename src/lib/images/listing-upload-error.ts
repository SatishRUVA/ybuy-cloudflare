import { ImagePrepError, type ImageProblem } from "./compress";

const PREP_MESSAGES: Record<ImageProblem, string> = {
  type: "Use a JPG, PNG or WebP photo.",
  too_large: "That photo is too big even after compressing. Try a smaller one.",
  too_small: "That photo is too small.",
  unreadable: "We couldn't read that photo. Try another one.",
};

export function listingUploadErrorMessage(error: unknown): string {
  if (error instanceof ImagePrepError) return PREP_MESSAGES[error.problem];
  if (error && typeof error === "object") {
    const code = "code" in error && typeof error.code === "string" ? error.code : "";
    const status = "status" in error ? error.status : "statusCode" in error ? error.statusCode : null;
    const message = "message" in error && typeof error.message === "string" ? error.message : "";
    if (
      code === "InvalidMimeType" ||
      code === "EntityTooLarge" ||
      status === 413 ||
      status === "413" ||
      /mime type.*not supported|exceeded.*(?:maximum|size)|(?:payload|entity).*too large/i.test(message)
    ) {
      return "This photo type isn't supported. Try another photo.";
    }
    if (
      status === 0 ||
      status === "0" ||
      /failed to fetch|fetch failed|networkerror|network request failed|load failed|network connection.*lost/i.test(message)
    ) {
      return "The upload didn't finish. Check your connection and try again.";
    }
  }
  return "We couldn't upload this photo. Try again.";
}
