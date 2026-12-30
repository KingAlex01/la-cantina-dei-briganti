"use client";

import Image from "next/image";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import LanguageSelector from "../LanguageSelector";
import LegalFooter from "../LegalFooter";
import { useLanguage } from "../LanguageProvider";
import { loyaltyCopy, walletBadges } from "../../lib/i18n/loyalty";
import styles from "./loyalty.module.css";

type ErrorKey = "invalid" | "exists" | "created" | "failed";

export default function LoyaltyForm({ threshold }: { threshold: number }) {
  const { language } = useLanguage();
  const copy = loyaltyCopy[language];
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [link, setLink] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/public/loyalty", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, phone, email, consent }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error === "exists" ? "exists" : data.error === "created_not_synced" ? "created"
          : data.error === "invalid" ? "invalid" : "failed");
      } else if (typeof data.link === "string" && data.link.startsWith("https://pay.google.com/gp/v/save/")) {
        setLink(data.link);
      } else setError("failed");
    } catch { setError("failed"); }
    finally { setBusy(false); }
  }

  return <main className={styles.page}>
    <div className={styles.wrap}>
      <nav className={styles.navigation}><Link href="/">{copy.home}</Link><LanguageSelector tone="dark" /></nav>
      <header><span>La cantina dei briganti · Mola di Bari</span><h1>{copy.title}</h1><p>{copy.intro(threshold)}</p></header>
      {link ? <section className={styles.panel}>
        <p>{copy.ready}</p>
        <a href={link} aria-label={copy.wallet}><Image src={walletBadges[language]} alt={copy.wallet} width={220} height={60} unoptimized /></a>
      </section> : <form className={styles.panel} onSubmit={submit}>
        <label>{copy.name}<input required maxLength={120} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>{copy.phone}<input required maxLength={30} autoComplete="tel" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
        <label>{copy.email}<input maxLength={254} autoComplete="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className={styles.consent}><input type="checkbox" required checked={consent} onChange={(e) => setConsent(e.target.checked)} />{copy.consent}</label>
        <Link href="/privacy">{copy.privacy}</Link>
        {error && <p role="alert" className={styles.error}>{copy[error]}</p>}
        <button type="submit" disabled={busy}>{busy ? copy.waiting : copy.submit}</button>
      </form>}
      <LegalFooter className={styles.footer}><Link href="/">{copy.home}</Link></LegalFooter>
    </div>
  </main>;
}
