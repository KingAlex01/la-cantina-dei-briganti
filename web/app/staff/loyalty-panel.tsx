"use client";

import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import styles from "./staff.module.css";

type Card = { id: string; stamps: number; rewards_redeemed: number; wallet_sync_error: string | null };
type Action = "stamp" | "redeem" | "link" | "sync" | "replace" | "delete";

export default function LoyaltyPanel({ client, customerId }: { client: SupabaseClient; customerId: string }) {
  const [card, setCard] = useState<Card | null>(null);
  const [threshold, setThreshold] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const result = await client.from("loyalty_cards").select("id,stamps,rewards_redeemed,wallet_sync_error")
      .eq("customer_id", customerId).maybeSingle();
    if (result.error) {
      setMessage("Carta non disponibile. Ricarica la scheda.");
      setLoading(false);
      return;
    }
    const next = result.data as Card | null;
    setCard(next);
    if (next) {
      const session = await client.auth.getSession();
      if (!session.data.session) {
        setMessage("Sessione scaduta. Accedi di nuovo.");
        setLoading(false);
        return;
      }
      try {
        const response = await fetch("/api/staff/loyalty/sync", {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session.data.session.access_token}` },
          body: JSON.stringify({ cardId: next.id, readOnly: true }),
        });
        const data = await response.json();
        if (!response.ok || !Number.isInteger(data.threshold) || data.threshold < 1) throw new Error("Regole non disponibili");
        setThreshold(data.threshold);
      } catch {
        setThreshold(null);
        setMessage("Regole della carta non disponibili. Riprova.");
      }
    } else setThreshold(null);
    setLoading(false);
  }, [client, customerId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function perform(action: Action) {
    if (!card || busy) return;
    if (action === "replace" && !window.confirm("Hai verificato il cliente? La vecchia carta sarà disattivata.")) return;
    if (action === "delete" && !window.confirm("Eliminare definitivamente la carta, i timbri e lo storico? Il cliente e le prenotazioni resteranno. La carta Wallet sarà disattivata.")) return;
    setBusy(true);
    setMessage("");
    try {
      const session = await client.auth.getSession();
      if (!session.data.session) throw new Error("Sessione scaduta");
      const response = await fetch(`/api/staff/loyalty/${action}`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session.data.session.access_token}` },
        body: JSON.stringify({ cardId: card.id }),
      });
      const data = await response.json();
      if (!response.ok) {
        setMessage(data.error === "not_available"
          ? "Timbro non disponibile: attendi il periodo previsto oppure riscatta il premio."
          : data.error === "busy" ? "Sincronizzazione in corso. Riprova tra poco."
            : "Operazione non riuscita. Ricarica la scheda e riprova.");
      } else if (action === "link") {
        if (typeof data.link !== "string") throw new Error("Link non valido");
        await navigator.clipboard.writeText(data.link);
        setMessage("Link copiato. Consegnalo solo al cliente verificato.");
      } else if (action === "sync") {
        setMessage(data.synced ? "Carta sincronizzata." : "Carta non aggiornata. Riprova.");
      } else if (action === "replace" && !data.revoked) {
        setMessage("Carta sostituita, ma disattivazione della vecchia in attesa. Verifica la coda revoche nel database.");
      } else if (action === "delete") {
        if (data.deleted !== true || typeof data.revoked !== "boolean") throw new Error("Risposta eliminazione non valida");
        setMessage(data.revoked ? "Carta eliminata e pass Wallet disattivato."
          : "Carta eliminata, ma disattivazione Wallet in attesa. Verifica la coda revoche nel database.");
      } else {
        setMessage(data.synced ? "Operazione salvata e carta aggiornata."
          : "Operazione salvata, ma carta non aggiornata. Usa Risincronizza.");
      }
      await load();
    } catch {
      setMessage("Esito non verificabile. Ricarica la scheda prima di riprovare.");
      await load();
    } finally { setBusy(false); }
  }

  return <section className={styles.loyaltyPanel} aria-label="Carta fedeltà">
    <h3 className={styles.sectionTitle}>Brigante&apos;s card</h3>
    {loading ? <p>Caricamento carta…</p> : !card ? <p>Nessuna carta associata.</p> : <>
      <p>Codice carta: <strong>{card.id.slice(-6).toUpperCase()}</strong> · Timbri: <strong>{card.stamps}/{threshold ?? "—"}</strong> · Premi: {card.rewards_redeemed}</p>
      <p className={styles.muted}>Verifica il cliente e confronta il codice con quello sul pass prima di timbrare o riscattare.</p>
      <div className={styles.panelActions}>
        <button className={styles.primaryButton} disabled={busy || threshold === null || card.stamps >= threshold} onClick={() => perform("stamp")}>Aggiungi timbro</button>
        <button className={styles.secondaryButton} disabled={busy || threshold === null || card.stamps < threshold} onClick={() => perform("redeem")}>Riscatta premio</button>
        <button className={styles.secondaryButton} disabled={busy} onClick={() => perform("link")}>Copia link carta</button>
        {card.wallet_sync_error && <button className={styles.secondaryButton} disabled={busy} onClick={() => perform("sync")}>Risincronizza</button>}
        <button className={styles.secondaryButton} disabled={busy} onClick={() => perform("replace")}>Sostituisci carta</button>
        <button className={styles.secondaryButton} disabled={busy} onClick={() => perform("delete")}>Elimina carta</button>
      </div>
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}
