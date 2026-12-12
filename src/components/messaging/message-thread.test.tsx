// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as CompressModule from "@/lib/images/compress";
import { MessageThread } from "./message-thread";

const upload = vi.fn();
const download = vi.fn();
const prepare = vi.fn();
const channel = { on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() };
const supabase = {
  storage: { from: vi.fn(() => ({ upload, download })) },
  channel: vi.fn(() => channel),
  removeChannel: vi.fn(),
};

vi.mock("@/lib/supabase/lazy", () => ({
  loadSupabaseBrowserClient: async () => supabase,
}));
vi.mock("@/components/safety/block-button", () => ({ BlockButton: () => null }));
vi.mock("@/lib/images/compress", async (original) => ({
  ...await original<typeof CompressModule>(),
  prepareListingPhoto: (...args: unknown[]) => prepare(...args),
}));

const bookingId = "80000000-0000-4000-8000-000000000001";
const userId = "90000000-0000-4000-8000-000000000001";
const thread = {
  threadId: "a0000000-0000-4000-8000-000000000001",
  viewerRole: "renter" as const,
  otherRole: "owner" as const,
  otherName: "Olivia",
  otherAvatarPath: null,
  listingTitle: "Folding tables",
  listingPhotoPath: null,
  bookingStatus: "confirmed",
  startDate: "2099-03-10",
  endDate: "2099-03-12",
  photoMaxBytes: 5,
  messageMaxChars: 2000,
  otherUserId: "a0000000-0000-4000-8000-000000000002",
  blocked: false,
  blockedByViewer: false,
  messages: [],
  hasMore: false,
};

const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => ({
  ok: true,
  json: async () => {
    if (init?.method !== "POST") return thread;
    const payload = JSON.parse(String(init.body)) as { photoPath: string };
    return {
      id: 1,
      body: "",
      redacted: false,
      createdAt: "2099-03-10T10:00:00Z",
      readAt: null,
      photoPath: payload.photoPath,
      mine: true,
      role: "renter",
      senderName: null,
    };
  },
}) as Response);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:prepared-photo");
  prepare.mockResolvedValue(new Blob(["clean"], { type: "image/webp" }));
  upload.mockResolvedValue({ error: null });
  download.mockResolvedValue({ data: new Blob(["clean"], { type: "image/webp" }), error: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MessageThread photo attachments", () => {
  it("uploads the re-encoded blob instead of the original photo", async () => {
    const original = new File(["original with metadata"], "phone-photo.jpg", { type: "image/jpeg" });
    const prepared = new Blob(["clean"], { type: "image/webp" });
    prepare.mockResolvedValue(prepared);

    render(
      <MessageThread
        bookingId={bookingId}
        userId={userId}
        online={false}
        typing={false}
        onTyping={vi.fn()}
        onBlocked={vi.fn()}
        onThreadLoaded={vi.fn()}
      />,
    );

    fireEvent.change(await screen.findByLabelText("Choose a photo"), { target: { files: [original] } });

    await waitFor(() => {
      expect(upload).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    expect(prepare).toHaveBeenCalledWith(
      original,
      { maxBytes: thread.photoMaxBytes, minEdgePx: 200, acceptedTypes: ["image/jpeg", "image/png", "image/webp"] },
      1600,
    );
    expect(upload).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^${bookingId}/${userId}/.+\\.webp$`)),
      prepared,
      { contentType: "image/webp", upsert: false },
    );
    expect(upload.mock.calls[0]?.[1]).not.toBe(original);
  });
});
