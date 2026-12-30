import { createClient } from "@supabase/supabase-js";
import { deactivateObject, loyaltyConfig } from "../../lib/loyalty/core.mjs";

export const config = { schedule: "37 * * * *" };

export default async function loyaltyRevocations() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Configurazione Supabase mancante per la revoca Wallet.");
  const wallet = loyaltyConfig();
  const client = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const claimed = await client.rpc("claim_loyalty_revocations");
  if (claimed.error || !Array.isArray(claimed.data)) throw new Error("Coda revoche Wallet non disponibile.");
  const outcomes = await Promise.all(claimed.data.map(async (item) => {
    let success = false;
    try {
      await deactivateObject(wallet, item.wallet_object_id);
      success = true;
    } catch {
      console.error("Disattivazione Wallet non riuscita.");
    }
    const finished = await client.rpc("finish_loyalty_revocation", {
      p_object_id: item.wallet_object_id, p_attempt: item.attempts, p_success: success,
    });
    if (finished.error || finished.data !== true) throw new Error("Esito revoca Wallet non registrato.");
    return success;
  }));
  if (outcomes.some((success) => !success)) throw new Error("Una o più revoche Wallet non sono riuscite.");
}
