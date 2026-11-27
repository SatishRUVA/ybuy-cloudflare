import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const deleteUser = vi.fn();
let admin: unknown;
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => admin }));

import { isCreatedInThisAttempt, removeDuplicateIfSafe } from "./post-sign-in";

const fresh = { id: "u1", created_at: new Date().toISOString() };
const old = { id: "u2", created_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  deleteUser.mockResolvedValue({ error: null });
  admin = { rpc, auth: { admin: { deleteUser } } };
});

describe("removeDuplicateIfSafe", () => {
  it("deletes a just-created account with no related data", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await removeDuplicateIfSafe(fresh)).toBe(true);
    expect(rpc).toHaveBeenCalledWith("account_has_related_data", { target: "u1" });
    expect(deleteUser).toHaveBeenCalledWith("u1");
  });

  it("keeps an account that has listings, bookings, messages, bids or payouts", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    expect(await removeDuplicateIfSafe(fresh)).toBe(false);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("keeps an older account without even checking", async () => {
    expect(await removeDuplicateIfSafe(old)).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("keeps the account when the data check fails or the admin client is missing", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect(await removeDuplicateIfSafe(fresh)).toBe(false);
    admin = null;
    expect(await removeDuplicateIfSafe(fresh)).toBe(false);
    expect(deleteUser).not.toHaveBeenCalled();
  });
});

describe("isCreatedInThisAttempt", () => {
  it("is true only inside the short window", () => {
    expect(isCreatedInThisAttempt(fresh.created_at)).toBe(true);
    expect(isCreatedInThisAttempt(old.created_at)).toBe(false);
  });
});
