import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "../supabase/server";
import { readJsonObject } from "../read-json-object";
import { loyaltyConfig } from "./config";
import { deactivateObject, saveLink, syncObject } from "./google-wallet";

const origins = new Set([
  "https://lacantinadeibriganti.com", "https://www.lacantinadeibriganti.com",
  "https://lacantinadeibriganti.netlify.app",
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Action = "stamp" | "redeem" | "link" | "sync" | "replace" | "delete";

export function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function requestError(request: Request) {
  const url = new URL(request.url);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const origin = request.headers.get("origin");
  if (!origin || request.headers.get("sec-fetch-site") === "cross-site"
    || (!origins.has(origin) && !(local && origin === url.origin))) return reply({ error: "invalid" }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "invalid" }, 415);
  }
  return null;
}

export async function syncCard(client: SupabaseClient, id: string, config: ReturnType<typeof loyaltyConfig>) {
  const start = await client.rpc("begin_loyalty_sync", { p_card_id: id });
  if (start.error || !start.data) {
    console.error("Carta fedeltà: sincronizzazione non avviata.");
    return false;
  }
  const card = start.data;
  let success = false;
  try {
    await syncObject(config, card);
    success = true;
  } catch {
    console.error("Carta fedeltà: sincronizzazione Wallet non riuscita.");
  }
  const finish = await client.rpc("finish_loyalty_sync", {
    p_card_id: id, p_token: card.token, p_version: card.version, p_success: success,
  });
  if (finish.error) {
    console.error("Carta fedeltà: registrazione della sincronizzazione non riuscita.");
    return false;
  }
  return success && finish.data === true;
}

async function revokeCard(client: SupabaseClient, objectId: string, config: ReturnType<typeof loyaltyConfig>) {
  const claim = await client.rpc("claim_loyalty_revocation", { p_object_id: objectId });
  if (claim.error || typeof claim.data !== "number") {
    console.error("Carta fedeltà: revoca non avviata.");
    return false;
  }
  let success = false;
  try {
    await deactivateObject(config, objectId);
    success = true;
  } catch {
    console.error("Carta fedeltà: disattivazione Wallet non riuscita.");
  }
  const finish = await client.rpc("finish_loyalty_revocation", {
    p_object_id: objectId, p_attempt: claim.data, p_success: success,
  });
  if (finish.error || finish.data !== true) {
    console.error("Carta fedeltà: esito revoca non registrato.");
    return false;
  }
  return success;
}

export async function staffPost(request: Request, action: Action) {
  const invalid = requestError(request);
  if (invalid) return invalid;
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) return reply({ error: "auth" }, 401);
  let id: string;
  let readOnly = false;
  try {
    const body = await readJsonObject(request, 300);
    if (Object.keys(body).some((key) => key !== "cardId" && key !== "readOnly")) return reply({ error: "invalid" }, 400);
    if (typeof body.cardId !== "string" || !uuid.test(body.cardId)) return reply({ error: "invalid" }, 400);
    id = body.cardId;
    if (body.readOnly !== undefined && (action !== "sync" || body.readOnly !== true)) return reply({ error: "invalid" }, 400);
    readOnly = body.readOnly === true;
  } catch {
    return reply({ error: "invalid" }, 400);
  }
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) throw new Error("Configurazione Supabase mancante");
    const auth = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } });
    const user = await auth.auth.getUser(token);
    if (user.error || !user.data.user) return reply({ error: "auth" }, 401);
    const client = createServerSupabaseClient();
    const staff = await client.from("staff_users").select("user_id").eq("user_id", user.data.user.id).maybeSingle();
    if (staff.error) throw staff.error;
    if (!staff.data) return reply({ error: "forbidden" }, 403);
    if (action === "delete") {
      const result = await client.rpc("delete_loyalty_card", { p_card_id: id, p_staff_user_id: user.data.user.id });
      if (result.error) {
        if (result.error.code === "P0002") return reply({ error: "not_found" }, 404);
        if (result.error.code === "40001") return reply({ error: "busy" }, 409);
        throw result.error;
      }
      if (!result.data || typeof result.data.wallet_object_id !== "string") throw new Error("Risposta carta non valida");
      let revoked = false;
      try {
        revoked = await revokeCard(client, result.data.wallet_object_id, loyaltyConfig());
      } catch {
        console.error("Carta fedeltà: configurazione revoca Wallet non disponibile.");
      }
      return reply({ deleted: true, revoked });
    }
    const config = loyaltyConfig();
    if (action === "sync" && readOnly) return reply({ threshold: config.stamps });
    if (action === "link") {
      const card = await client.from("loyalty_cards").select("id,wallet_object_id")
        .eq("id", id).maybeSingle();
      if (card.error) throw card.error;
      if (!card.data) return reply({ error: "not_found" }, 404);
      if (!(await syncCard(client, id, config))) return reply({ error: "sync_failed" }, 503);
      return reply({ link: saveLink(config, card.data.wallet_object_id) });
    }
    if (action === "sync") return reply({ synced: await syncCard(client, id, config) });
    const name = action === "stamp" ? "add_loyalty_stamp"
      : action === "redeem" ? "redeem_loyalty_reward" : "replace_loyalty_card";
    const params = {
      p_card_id: id, p_staff_user_id: user.data.user.id,
      ...(action === "stamp" ? { p_cooldown_hours: config.cooldown, p_max_stamps: config.stamps }
        : action === "redeem" ? { p_stamps_for_reward: config.stamps } : { p_issuer_id: config.issuerId }),
    };
    const result = await client.rpc(name, params);
    if (result.error) {
      if (result.error.code === "P0002") return reply({ error: "not_found" }, 404);
      if (result.error.code === "P0001") return reply({ error: "not_available" }, 409);
      if (result.error.code === "40001") return reply({ error: "busy" }, 409);
      throw result.error;
    }
    if (!result.data || typeof result.data.id !== "string") throw new Error("Risposta carta non valida");
    const revoked = action !== "replace" || (typeof result.data.old_wallet_object_id === "string"
      && await revokeCard(client, result.data.old_wallet_object_id, config));
    const synced = await syncCard(client, result.data.id, config);
    return reply({ saved: true, synced, revoked });
  } catch {
    console.error("Carta fedeltà: operazione staff non disponibile.");
    return reply({ error: "failed" }, 503);
  }
}
