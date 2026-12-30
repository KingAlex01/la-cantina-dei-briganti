import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import { classPayload, loyaltyConfig, loyaltyRules, objectPayload, saveLink, syncObject } from "../lib/loyalty/core.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "test:server-only", shortCircuit: true };
    if (specifier === "@supabase/supabase-js") return { url: "test:loyalty-auth", shortCircuit: true };
    if (specifier.endsWith("/lib/supabase/server") || specifier === "../supabase/server") {
      return { url: "test:loyalty-server", shortCircuit: true };
    }
    try { return nextResolve(specifier, context); }
    catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND" || !specifier.startsWith(".")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
  load(url, context, nextLoad) {
    const sources = {
      "test:server-only": "",
      "test:loyalty-auth": "export function createClient() { return { ...globalThis.loyaltyTest.client, auth: { async getUser() { return { data: { user: globalThis.loyaltyTest.authenticated ? { id: 'staff-id' } : null }, error: null }; } } }; }",
      "test:loyalty-server": "export function createServerSupabaseClient() { return globalThis.loyaltyTest.client; }",
    };
    if (Object.hasOwn(sources, url)) return { format: "module", source: sources[url], shortCircuit: true };
    return nextLoad(url, context);
  },
});

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const cardId = "12345678-1234-4234-8234-123456789abc";
const objectId = `123456789.${cardId}`;
const savedEnv = { ...process.env };
Object.assign(process.env, {
  GOOGLE_WALLET_ISSUER_ID: "123456789",
  GOOGLE_WALLET_CLASS_SUFFIX: "brigante",
  GOOGLE_WALLET_SA_EMAIL: "test@example.test",
  GOOGLE_WALLET_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).replace(/\n/g, "\\n"),
  LOYALTY_STAMPS_FOR_REWARD: "6",
  LOYALTY_STAMP_COOLDOWN_HOURS: "12",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.test",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test",
});
test.after(() => { process.env = savedEnv; delete globalThis.loyaltyTest; });

const publicRoute = await import("../app/api/public/loyalty/route.ts");
const stampRoute = await import("../app/api/staff/loyalty/stamp/route.ts");
const redeemRoute = await import("../app/api/staff/loyalty/redeem/route.ts");
const deleteRoute = await import("../app/api/staff/loyalty/delete/route.ts");
const { default: processRevocations } = await import("../netlify/functions/loyalty-revocations.mjs");

function request(path, body, token = "staff-token") {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { origin: "http://localhost", "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

function scenario(context, options = {}) {
  const state = { authenticated: true, staff: true, exists: false, cooldown: false, patchFails: false,
    revokeFails: false, revocations: [], finished: [], stamps: 0, deleted: false, calls: [], ...options };
  state.client = {
    from(table) {
      assert.equal(table, "staff_users");
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.staff ? { user_id: "staff-id" } : null }) }) }) };
    },
    async rpc(name, args) {
      state.calls.push(name);
      if (name === "create_loyalty_card") return state.exists ? { error: { code: "P0001" } }
        : { data: { id: cardId, wallet_object_id: objectId } };
      if (name === "add_loyalty_stamp") {
        if (state.cooldown) return { error: { code: "P0001" } };
        state.stamps++;
        return { data: { id: cardId } };
      }
      if (name === "redeem_loyalty_reward") {
        if (state.stamps < args.p_stamps_for_reward) return { error: { code: "P0001" } };
        state.stamps = 0;
        return { data: { id: cardId } };
      }
      if (name === "begin_loyalty_sync") return {
        data: { id: cardId, wallet_object_id: objectId, stamps: state.stamps, version: 1, token: cardId },
      };
      if (name === "finish_loyalty_sync") return { data: args.p_success };
      if (name === "delete_loyalty_card") {
        if (state.deleteBusy) return { error: { code: "40001" } };
        if (state.deleted) return { error: { code: "P0002" } };
        state.deleted = true;
        return { data: { wallet_object_id: objectId } };
      }
      if (name === "claim_loyalty_revocation") return { data: 1 };
      if (name === "claim_loyalty_revocations") return { data: state.revocations };
      if (name === "finish_loyalty_revocation") { state.finished.push(args); return { data: true }; }
      throw new Error(`RPC inattesa: ${name}`);
    },
  };
  globalThis.loyaltyTest = state;
  context.mock.method(console, "error", () => {});
  context.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "mock-token", expires_in: 3600 });
    }
    assert.match(url, /^https:\/\/walletobjects\.googleapis\.com\//);
    if (init.method === "PATCH" && (state.patchFails || (state.revokeFails && JSON.parse(init.body).state === "INACTIVE"))) {
      return new Response(null, { status: 503 });
    }
    return Response.json({});
  });
  return state;
}

test("la classe Wallet usa il colore e i due loghi PNG della fidelity card", () => {
  const config = loyaltyConfig();
  const walletClass = classPayload(config);
  const description = { defaultValue: { language: "it", value: "La cantina dei briganti" } };
  assert.equal(walletClass.hexBackgroundColor, "#1F3A2A");
  assert.deepEqual(walletClass.programLogo, {
    sourceUri: { uri: "https://lacantinadeibriganti.com/wallet/logo-square.png" },
    contentDescription: description,
  });
  assert.deepEqual(walletClass.wideProgramLogo, {
    sourceUri: { uri: "https://lacantinadeibriganti.com/wallet/logo-wide.png" },
    contentDescription: description,
  });
  const walletObject = objectPayload(config, { id: cardId, wallet_object_id: objectId, stamps: 0 });
  assert.doesNotMatch(JSON.stringify({ walletClass, walletObject }), /\.svg/i);
});

test("JWT Wallet firmato contiene soltanto gli ID dell'oggetto e della classe", () => {
  const config = loyaltyConfig();
  const token = saveLink(config, objectId).split("/").at(-1);
  assert.ok(token.length < 1800);
  const [header, payload, signature] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url")), { alg: "RS256", typ: "JWT" });
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  assert.equal(claims.iss, config.email);
  assert.equal(claims.aud, "google");
  assert.equal(claims.typ, "savetowallet");
  assert.ok(Number.isInteger(claims.iat));
  assert.ok(claims.origins.includes("https://lacantinadeibriganti.com"));
  assert.deepEqual(claims.payload, { loyaltyObjects: [{ id: objectId, classId: config.classId }] });
  assert.ok(verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, "base64url")));
  const card = objectPayload(config, { id: cardId, wallet_object_id: objectId, stamps: 2 });
  assert.equal(card.barcode.value, cardId);
  assert.equal(card.loyaltyPoints.balance.string, "2/6");
  assert.equal(card.textModulesData[0].body, "789ABC");
  assert.equal("accountName" in card || "accountId" in card, false);
});

test("regole configurabili non accettano valori malformati", () => {
  const original = process.env.LOYALTY_STAMP_COOLDOWN_HOURS;
  try {
    process.env.LOYALTY_STAMP_COOLDOWN_HOURS = "";
    assert.throws(() => loyaltyRules());
    process.env.LOYALTY_STAMP_COOLDOWN_HOURS = "12";
    assert.deepEqual(loyaltyRules(), { stamps: 6, cooldown: 12 });
  } finally { process.env.LOYALTY_STAMP_COOLDOWN_HOURS = original; }
});

test("iscrizione valida, input errati e carta esistente", async (context) => {
  const state = scenario(context);
  const body = { name: "Mario Rossi", phone: "3331234567", email: "", consent: true };
  assert.equal((await publicRoute.POST(request("/api/public/loyalty", { ...body, consent: false }))).status, 400);
  assert.equal((await publicRoute.POST(request("/api/public/loyalty", { ...body, email: 123 }))).status, 400);
  assert.equal((await publicRoute.POST(request("/api/public/loyalty", { ...body, extra: true }))).status, 400);
  assert.equal(state.calls.length, 0);
  state.exists = true;
  const exists = await publicRoute.POST(request("/api/public/loyalty", body));
  assert.equal(exists.status, 409);
  assert.deepEqual(await exists.json(), { error: "exists" });
  state.exists = false;
  const created = await publicRoute.POST(request("/api/public/loyalty", body));
  assert.equal(created.status, 201);
  assert.match((await created.json()).link, /^https:\/\/pay\.google\.com\/gp\/v\/save\//);
});

test("senza token o fuori dallo staff non si possono aggiungere timbri", async (context) => {
  const state = scenario(context, { staff: false });
  assert.equal((await stampRoute.POST(request("/api/staff/loyalty/stamp", { cardId }, ""))).status, 401);
  assert.equal((await stampRoute.POST(request("/api/staff/loyalty/stamp", { cardId }))).status, 403);
  assert.equal(state.calls.length, 0);
  state.authenticated = false;
  assert.equal((await stampRoute.POST(request("/api/staff/loyalty/stamp", { cardId }))).status, 401);
});

test("il conflitto di inserimento riusa solo l'oggetto Wallet attivo e corretto", async (context) => {
  const config = loyaltyConfig();
  const card = { id: cardId, wallet_object_id: objectId, stamps: 2 };
  let valid = true;
  context.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "mock", expires_in: 3600 });
    if (init.method === "POST") return new Response(null, { status: 409 });
    if (init.method === "GET") return Response.json({
      id: objectId, classId: config.classId, state: valid ? "ACTIVE" : "INACTIVE", barcode: { value: cardId },
    });
    return Response.json({});
  });
  await syncObject(config, card);
  valid = false;
  await assert.rejects(() => syncObject(config, card), /oggetto wallet esistente non valido/i);
});

test("cooldown e riscatto negano le operazioni non disponibili", async (context) => {
  const state = scenario(context, { cooldown: true });
  assert.equal((await stampRoute.POST(request("/api/staff/loyalty/stamp", { cardId }))).status, 409);
  assert.equal((await redeemRoute.POST(request("/api/staff/loyalty/redeem", { cardId }))).status, 409);
  assert.equal(state.stamps, 0);
  state.stamps = 6;
  assert.equal((await redeemRoute.POST(request("/api/staff/loyalty/redeem", { cardId }))).status, 200);
  assert.equal(state.stamps, 0);
});

test("un errore PATCH lascia il timbro salvato e segnala la mancata sincronizzazione", async (context) => {
  const state = scenario(context, { patchFails: true });
  const response = await stampRoute.POST(request("/api/staff/loyalty/stamp", { cardId }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { saved: true, synced: false, revoked: true });
  assert.equal(state.stamps, 1);
  assert.ok(state.calls.includes("finish_loyalty_sync"));
});

test("solo lo staff può eliminare la carta e disattivare il pass", async (context) => {
  const state = scenario(context, { staff: false });
  assert.equal((await deleteRoute.POST(request("/api/staff/loyalty/delete", { cardId }, ""))).status, 401);
  assert.equal((await deleteRoute.POST(request("/api/staff/loyalty/delete", { cardId }))).status, 403);
  assert.equal(state.deleted, false);
  state.staff = true;
  const response = await deleteRoute.POST(request("/api/staff/loyalty/delete", { cardId }));
  assert.deepEqual(await response.json(), { deleted: true, revoked: true });
  assert.equal(response.status, 200);
  assert.equal(state.deleted, true);
  assert.equal((await deleteRoute.POST(request("/api/staff/loyalty/delete", { cardId }))).status, 404);
});

test("la carta eliminata resta eliminata anche se la revoca Wallet fallisce", async (context) => {
  const state = scenario(context, { revokeFails: true });
  const response = await deleteRoute.POST(request("/api/staff/loyalty/delete", { cardId }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { deleted: true, revoked: false });
  assert.equal(state.deleted, true);
  assert.deepEqual(state.finished, [{ p_object_id: objectId, p_attempt: 1, p_success: false }]);
});

test("l'eliminazione attende una sincronizzazione in corso", async (context) => {
  const state = scenario(context, { deleteBusy: true });
  const response = await deleteRoute.POST(request("/api/staff/loyalty/delete", { cardId }));
  assert.equal(response.status, 409);
  assert.equal(state.deleted, false);
  assert.ok(!state.calls.includes("claim_loyalty_revocation"));
});

test("configurazione Wallet assente non impedisce l'eliminazione", async (context) => {
  const state = scenario(context);
  const issuer = process.env.GOOGLE_WALLET_ISSUER_ID;
  delete process.env.GOOGLE_WALLET_ISSUER_ID;
  context.after(() => { process.env.GOOGLE_WALLET_ISSUER_ID = issuer; });
  const response = await deleteRoute.POST(request("/api/staff/loyalty/delete", { cardId }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { deleted: true, revoked: false });
  assert.equal(state.deleted, true);
});

test("la funzione programmata registra gli errori di revoca e segnala il fallimento", async (context) => {
  const oldKey = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_SECRET_KEY = "server-test";
  context.after(() => {
    if (oldKey === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = oldKey;
  });
  const state = scenario(context, { revokeFails: true, revocations: [{ wallet_object_id: objectId, attempts: 2 }] });
  await assert.rejects(() => processRevocations(), /revoche Wallet/);
  assert.deepEqual(state.finished, [{ p_object_id: objectId, p_attempt: 2, p_success: false }]);
  state.revokeFails = false;
  await processRevocations();
  assert.equal(state.finished[1].p_success, true);
});
