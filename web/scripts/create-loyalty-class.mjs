import { classPayload, loyaltyConfig, walletRequest } from "../lib/loyalty/core.mjs";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && !["--check", "--publish"].includes(args[0]))) {
  throw new Error("Usa --check oppure --publish.");
}
const config = loyaltyConfig();
const payload = classPayload(config);
if (args[0] !== "--publish") {
  console.log("Configurazione della classe Wallet valida. Per pubblicare usa --publish.");
} else {
  const path = `loyaltyClass/${encodeURIComponent(config.classId)}`;
  const existing = await walletRequest(config, "GET", path);
  if (!existing.ok && existing.status !== 404) throw new Error(`Lettura classe Wallet fallita (HTTP ${existing.status}).`);
  const response = await walletRequest(config, existing.status === 404 ? "POST" : "PATCH",
    existing.status === 404 ? "loyaltyClass" : path, payload);
  if (!response.ok) throw new Error(`Pubblicazione classe Wallet fallita (HTTP ${response.status}).`);
  console.log("Classe Wallet pubblicata.");
}
