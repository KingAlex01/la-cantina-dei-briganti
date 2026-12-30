import { createPrivateKey, sign } from "node:crypto";

const walletBase = "https://walletobjects.googleapis.com/walletobjects/v1";
const tokenUrl = "https://oauth2.googleapis.com/token";
const scope = "https://www.googleapis.com/auth/wallet_object.issuer";
const siteOrigin = "https://lacantinadeibriganti.com";
const origins = [siteOrigin, "https://www.lacantinadeibriganti.com", "https://lacantinadeibriganti.netlify.app"];
let cachedToken;

export function loyaltyRules() {
  const rawStamps = process.env.LOYALTY_STAMPS_FOR_REWARD ?? "6";
  const rawCooldown = process.env.LOYALTY_STAMP_COOLDOWN_HOURS ?? "12";
  const stamps = Number(rawStamps);
  const cooldown = Number(rawCooldown);
  if (!/^\d{1,4}$/.test(rawStamps) || !/^\d{1,4}$/.test(rawCooldown)
    || !Number.isInteger(stamps) || stamps < 1 || stamps > 1000
    || !Number.isInteger(cooldown) || cooldown < 0 || cooldown > 8760) {
    throw new Error("Regole carta fedeltà non valide.");
  }
  return { stamps, cooldown };
}

export function loyaltyConfig() {
  const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID;
  const suffix = process.env.GOOGLE_WALLET_CLASS_SUFFIX;
  const email = process.env.GOOGLE_WALLET_SA_EMAIL;
  const key = process.env.GOOGLE_WALLET_PRIVATE_KEY?.replace(/\\n/g, "\n");
  const { stamps, cooldown } = loyaltyRules();
  if (!issuerId || !/^\d{1,32}$/.test(issuerId) || !suffix || !/^[A-Za-z0-9._-]{1,100}$/.test(suffix)
    || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !key) {
    throw new Error("Configurazione carta fedeltà non valida.");
  }
  const privateKey = createPrivateKey(key);
  if (privateKey.asymmetricKeyType !== "rsa" || (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error("Chiave Wallet non valida.");
  }
  return { issuerId, classId: `${issuerId}.${suffix}`, email, privateKey, stamps, cooldown };
}

function jwt(claims, config) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), config.privateKey).toString("base64url")}`;
}

export function saveLink(config, objectId) {
  const token = jwt({
    iss: config.email, aud: "google", typ: "savetowallet", iat: Math.floor(Date.now() / 1000), origins,
    payload: { loyaltyObjects: [{ id: objectId, classId: config.classId }] },
  }, config);
  if (token.length >= 1800) throw new Error("Link Wallet troppo lungo.");
  return `https://pay.google.com/gp/v/save/${token}`;
}

export function classPayload(config) {
  const contentDescription = { defaultValue: { language: "it", value: "La cantina dei briganti" } };
  return {
    id: config.classId, issuerName: "La cantina dei briganti", programName: "Fidelity Card",
    reviewStatus: "UNDER_REVIEW", hexBackgroundColor: "#1F3A2A",
    programLogo: { sourceUri: { uri: `${siteOrigin}/wallet/logo-square.png` }, contentDescription },
    wideProgramLogo: { sourceUri: { uri: `${siteOrigin}/wallet/logo-wide.png` }, contentDescription },
  };
}

export function objectPayload(config, card) {
  return {
    id: card.wallet_object_id, classId: config.classId, state: "ACTIVE",
    barcode: { type: "QR_CODE", value: card.id },
    textModulesData: [{ id: "card_code", header: "Codice carta", body: card.id.slice(-6).toUpperCase() }],
    loyaltyPoints: { label: "Timbri", balance: { string: `${card.stamps}/${config.stamps}` } },
  };
}

async function accessToken(config) {
  if (cachedToken && cachedToken.email === config.email && cachedToken.expires > Date.now() + 60000) return cachedToken.value;
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt({ iss: config.email, scope, aud: tokenUrl, iat: now, exp: now + 3600 }, config);
  const response = await fetch(tokenUrl, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    signal: AbortSignal.timeout(10000), cache: "no-store",
  });
  if (!response.ok) throw new Error(`Wallet OAuth HTTP ${response.status}`);
  const data = await response.json();
  if (typeof data.access_token !== "string" || !data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0) {
    throw new Error("Risposta Wallet OAuth non valida.");
  }
  cachedToken = { email: config.email, value: data.access_token, expires: Date.now() + data.expires_in * 1000 };
  return cachedToken.value;
}

export async function walletRequest(config, method, path, body) {
  const token = await accessToken(config);
  return fetch(`${walletBase}/${path}`, {
    method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000), cache: "no-store",
  });
}

export async function syncObject(config, card) {
  const insert = await walletRequest(config, "POST", "loyaltyObject", objectPayload(config, card));
  if (!insert.ok && insert.status !== 409) throw new Error(`Wallet insert HTTP ${insert.status}`);
  if (insert.status === 409) {
    const existing = await walletRequest(config, "GET", `loyaltyObject/${encodeURIComponent(card.wallet_object_id)}`);
    if (!existing.ok) throw new Error(`Wallet lettura HTTP ${existing.status}`);
    const object = await existing.json();
    if (object.id !== card.wallet_object_id || object.classId !== config.classId
      || object.state !== "ACTIVE" || object.barcode?.value !== card.id) {
      throw new Error("Oggetto Wallet esistente non valido.");
    }
  }
  const patch = await walletRequest(config, "PATCH", `loyaltyObject/${encodeURIComponent(card.wallet_object_id)}`, {
    loyaltyPoints: { label: "Timbri", balance: { string: `${card.stamps}/${config.stamps}` } },
  });
  if (!patch.ok) throw new Error(`Wallet patch HTTP ${patch.status}`);
}

export async function deactivateObject(config, objectId) {
  const response = await walletRequest(config, "PATCH", `loyaltyObject/${encodeURIComponent(objectId)}`, { state: "INACTIVE" });
  if (!response.ok) throw new Error(`Wallet disattivazione HTTP ${response.status}`);
}
