/**
 * One wrapper for every staff RPC. 13a+ functions return `{ok:false, code}` for refusals instead
 * of raising, so a plain `client.rpc()` would look successful. This helper turns both kinds of
 * failure into one typed error; UI code never has to inspect `data.ok`.
 */
export type RpcClient = {
  rpc(
    fn: string,
    args?: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: PostgrestRpcError | null }>;
};

export type PostgrestRpcError = {
  message: string;
  code?: string;
  details?: string | null;
  hint?: string | null;
};

/** Known staff refusal codes; unknown codes keep their literal type via `string & {}`. */
export const STAFF_ERROR_STATUS = {
  rpc_error: 502,
  forbidden: 403,
  mfa_required: 403,
  reauth_required: 403,
  feature_disabled: 403,
  invalid_request: 422,
  validation_failed: 422,
  config_invalid: 422,
  config_not_found: 404,
  version_not_pending: 409,
  staff_self_change: 403,
  too_many_attempts: 429,
} as const;

export type StaffErrorCode = keyof typeof STAFF_ERROR_STATUS | (string & {});

const MESSAGES: Partial<Record<StaffErrorCode, string>> = {
  rpc_error: "The staff action could not be completed.",
  forbidden: "You do not have access to this action.",
  mfa_required: "Multi-factor authentication is required.",
  reauth_required: "Enter a fresh authentication code to continue.",
  feature_disabled: "This feature is turned off.",
  config_invalid: "That configuration change is not valid.",
  config_not_found: "That configuration version was not found.",
  version_not_pending: "That version is no longer pending.",
};

export class StaffRpcError extends Error {
  readonly code: StaffErrorCode;
  readonly rpc: string;
  readonly status: number;
  /** The refusal payload, preserved for fields such as `requestId` and validation details. */
  readonly payload: Record<string, unknown>;

  constructor(code: StaffErrorCode, rpc: string, payload: Record<string, unknown> = {}) {
    super(typeof payload.message === "string" ? payload.message : (MESSAGES[code] ?? `Staff action refused (${code}).`));
    this.name = "StaffRpcError";
    this.code = code;
    this.rpc = rpc;
    this.status = STAFF_ERROR_STATUS[code as keyof typeof STAFF_ERROR_STATUS] ?? 400;
    this.payload = payload;
  }

  toBody() {
    return { error: this.message, code: this.code };
  }
}

type Refusal = { ok: false; code: string };
function isRefusal(value: unknown): value is Refusal {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).ok === false &&
    typeof (value as Record<string, unknown>).code === "string"
  );
}

export async function callStaffRpc<T>(
  client: RpcClient,
  rpc: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  let result: Awaited<ReturnType<RpcClient["rpc"]>>;
  try {
    result = await client.rpc(rpc, args);
  } catch (cause) {
    throw new StaffRpcError("rpc_error", rpc, {
      message: cause instanceof Error ? cause.message : "The staff action could not be completed.",
    });
  }
  if (result.error) {
    throw new StaffRpcError("rpc_error", rpc, {
      message: result.error.message,
      details: result.error.details,
      hint: result.error.hint,
      postgresCode: result.error.code,
    });
  }
  if (isRefusal(result.data)) {
    const payload = { ...result.data } as Record<string, unknown>;
    const code = String(payload.code);
    delete payload.ok;
    delete payload.code;
    throw new StaffRpcError(code, rpc, { ...payload, code });
  }
  return result.data as T;
}
