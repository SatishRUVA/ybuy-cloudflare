// @vitest-environment node
import { callStaffRpc, StaffRpcError, type RpcClient } from "./rpc";

const client = (data: unknown, error: null | { message: string } = null): RpcClient => ({
  rpc: async () => ({ data, error }),
});

it("returns successful RPC payloads unchanged", async () => {
  expect(await callStaffRpc<{ ok: true; role: string }>(client({ ok: true, role: "admin" }), "staff_me")).toEqual({
    ok: true,
    role: "admin",
  });
  expect(await callStaffRpc(client(null), "staff_me")).toBeNull();
  expect(await callStaffRpc(client([{ id: 1 }]), "staff_list")).toEqual([{ id: 1 }]);
});

it("turns a refusal payload into a typed error with its status and extra fields", async () => {
  await expect(
    callStaffRpc(
      client({ ok: false, code: "reauth_required", requestId: "req-1" }),
      "config_set",
    ),
  ).rejects.toMatchObject({
    name: "StaffRpcError",
    code: "reauth_required",
    status: 403,
    rpc: "config_set",
    payload: { requestId: "req-1", code: "reauth_required" },
  });
});

it("turns PostgREST and transport failures into rpc_error", async () => {
  await expect(callStaffRpc(client(null, { message: "permission denied" }), "flag_set")).rejects.toMatchObject({
    code: "rpc_error",
    status: 502,
    payload: { message: "permission denied" },
  });
  await expect(
    callStaffRpc(
      { rpc: async () => { throw new Error("network down"); } },
      "flag_set",
    ),
  ).rejects.toBeInstanceOf(StaffRpcError);
});

it("keeps unknown refusal codes and exposes an API body", async () => {
  try {
    await callStaffRpc(client({ ok: false, code: "new_code" }), "future_action");
    throw new Error("expected a refusal");
  } catch (error) {
    expect(error).toBeInstanceOf(StaffRpcError);
    const e = error as StaffRpcError;
    expect(e.code).toBe("new_code");
    expect(e.status).toBe(400);
    expect(e.toBody()).toEqual({ error: "Staff action refused (new_code).", code: "new_code" });
  }
});
