import { createServerSupabaseClient } from "../../../../lib/supabase/server";
import { readJsonObject } from "../../../../lib/read-json-object";
import { loyaltyConfig } from "../../../../lib/loyalty/config";
import { saveLink } from "../../../../lib/loyalty/google-wallet";
import { reply, requestError, syncCard } from "../../../../lib/loyalty/server";

export async function POST(request: Request) {
  const invalid = requestError(request);
  if (invalid) return invalid;
  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, 2000); }
  catch { return reply({ error: "invalid" }, 400); }
  if (Object.keys(body).some((key) => !["name", "phone", "email", "consent", "website"].includes(key))
    || (body.email !== undefined && typeof body.email !== "string")
    || (body.website !== undefined && typeof body.website !== "string")) return reply({ error: "invalid" }, 400);
  const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  let phoneKey = phone.replace(/\D/g, "");
  if (phoneKey.length >= 12 && phoneKey.startsWith("0039")) phoneKey = phoneKey.slice(4);
  else if (phoneKey.length >= 12 && phoneKey.startsWith("39")) phoneKey = phoneKey.slice(2);
  if (!/^\S+\s+\S+/.test(name) || name.length > 120 || phone.length > 30 || !/^\d{6,15}$/.test(phoneKey)
    || email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    || body.consent !== true || body.website) return reply({ error: "invalid" }, 400);
  try {
    const config = loyaltyConfig();
    const client = createServerSupabaseClient();
    const result = await client.rpc("create_loyalty_card", {
      p_phone: phone, p_name: name, p_email: email || null, p_issuer_id: config.issuerId, p_consent: true,
    });
    if (result.error) {
      if (result.error.code === "P0001") return reply({ error: "exists" }, 409);
      throw result.error;
    }
    if (!result.data || typeof result.data.id !== "string" || typeof result.data.wallet_object_id !== "string") {
      throw new Error("Risposta carta non valida");
    }
    if (!(await syncCard(client, result.data.id, config))) return reply({ error: "created_not_synced" }, 503);
    return reply({ link: saveLink(config, result.data.wallet_object_id) }, 201);
  } catch {
    console.error("Carta fedeltà: iscrizione non disponibile.");
    return reply({ error: "failed" }, 503);
  }
}
