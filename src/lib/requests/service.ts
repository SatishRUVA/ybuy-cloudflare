import { callRpc } from "@/lib/handoff/service";
import type { RpcClient } from "@/lib/search/service";
import { MyRequestsSchema, NearbyRequestsSchema } from "./schema";

/** Phase 10a item requests. Radius, expiry and limits come from platform_config in the database. */
export const listNearbyRequests = async (db: RpcClient, zip?: string) =>
  NearbyRequestsSchema.parse(await callRpc(db, "list_item_requests", { p_scope: "nearby", p_zip: zip ?? null }));

export const listMyRequests = async (db: RpcClient) =>
  MyRequestsSchema.parse(await callRpc(db, "list_item_requests", { p_scope: "mine", p_zip: null }));

export const createRequest = async (
  db: RpcClient,
  v: {
    title: string;
    description?: string | undefined;
    category?: string | undefined;
    zip?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
  },
) =>
  callRpc(db, "create_item_request", {
    p_title: v.title,
    p_description: v.description ?? null,
    p_category: v.category ?? null,
    p_zip: v.zip ?? null,
    p_from: v.from ?? null,
    p_to: v.to ?? null,
  });

export const replyToRequest = async (db: RpcClient, requestId: string, listingId: string, message?: string) =>
  callRpc(db, "reply_to_item_request", { p_request: requestId, p_listing: listingId, p_message: message ?? null });

export const closeRequest = async (db: RpcClient, requestId: string) =>
  callRpc(db, "close_item_request", { p_request: requestId });
