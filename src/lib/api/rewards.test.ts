import { getSignupRewardStatus } from "./rewards";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/lazy", () => ({ loadSupabaseBrowserClient: async () => ({ rpc: mocks.rpc }) }));
const proof = {
  userId: "00000000-0000-4000-8000-000000000001", status: "granted", balancePoints: 932,
  grant: { id: "00000000-0000-4000-8000-000000000099", points: 725, creditCents: 1450 },
};

it("returns the server ledger and balance without passing a caller-supplied user", async () => {
  mocks.rpc.mockResolvedValue({ data: proof, error: null });
  expect(await getSignupRewardStatus()).toEqual(proof);
  expect(mocks.rpc).toHaveBeenCalledWith("my_signup_reward_status");
});

it.each([
  { ...proof, grant: null },
  { ...proof, grant: { ...proof.grant, creditCents: 14.5 } },
  { ...proof, phoneHash: "private" },
])("refuses an invalid reward proof instead of fabricating success", async (data) => {
  mocks.rpc.mockResolvedValue({ data, error: null });
  await expect(getSignupRewardStatus()).rejects.toThrow();
});

it("surfaces RPC failures instead of returning an empty balance", async () => {
  mocks.rpc.mockResolvedValue({ data: null, error: new Error("Reward service unavailable") });
  await expect(getSignupRewardStatus()).rejects.toThrow("Reward service unavailable");
});
