import type { SiteLanguage } from "./languages";

export const loyaltyCopy: Record<SiteLanguage, {
  title: string; intro: (stamps: number) => string; name: string; phone: string; email: string;
  consent: string; privacy: string; submit: string; waiting: string; ready: string; wallet: string;
  invalid: string; exists: string; created: string; failed: string; home: string;
}> = {
  it: {
    title: "Fidelity Card", intro: (n) => `Raccogli ${n} timbri: il dessert è in omaggio.`,
    name: "Nome e cognome", phone: "Cellulare", email: "Email (facoltativa)",
    consent: "Accetto il trattamento dei dati per la carta fedeltà.", privacy: "Leggi l'informativa privacy",
    submit: "Crea la carta", waiting: "Creazione in corso…", ready: "La tua carta è pronta.",
    wallet: "Aggiungi a Google Wallet", invalid: "Controlla i dati e il consenso.",
    exists: "Per questo numero esiste già una carta: chiedi allo staff.",
    created: "Carta creata, ma non ancora disponibile su Wallet. Chiedi allo staff.",
    failed: "Impossibile completare l'operazione. Se hai già inviato la richiesta, chiedi allo staff.",
    home: "Pagina iniziale",
  },
  en: {
    title: "Fidelity Card", intro: (n) => `Collect ${n} stamps and enjoy a free dessert.`,
    name: "Full name", phone: "Mobile number", email: "Email (optional)",
    consent: "I agree to the processing of my data for the loyalty card.", privacy: "Read the privacy notice",
    submit: "Create card", waiting: "Creating your card…", ready: "Your card is ready.",
    wallet: "Add to Google Wallet", invalid: "Check your details and consent.",
    exists: "A card already exists for this number: please ask our staff.",
    created: "Your card was created but is not yet available in Wallet. Please ask our staff.",
    failed: "The request could not be completed. If you already submitted it, please ask our staff.",
    home: "Home",
  },
  es: {
    title: "Fidelity Card", intro: (n) => `Reúne ${n} sellos y disfruta de un postre gratis.`,
    name: "Nombre y apellidos", phone: "Teléfono móvil", email: "Correo electrónico (opcional)",
    consent: "Acepto el tratamiento de mis datos para la tarjeta de fidelidad.", privacy: "Lee la información de privacidad",
    submit: "Crear tarjeta", waiting: "Creando tarjeta…", ready: "Tu tarjeta está lista.",
    wallet: "Añadir a Google Wallet", invalid: "Revisa tus datos y el consentimiento.",
    exists: "Ya existe una tarjeta para este número: consulta al personal.",
    created: "La tarjeta está creada, pero aún no está disponible en Wallet. Consulta al personal.",
    failed: "No se pudo completar la solicitud. Si ya la enviaste, consulta al personal.",
    home: "Inicio",
  },
  fr: {
    title: "Fidelity Card", intro: (n) => `Collectionnez ${n} tampons pour un dessert offert.`,
    name: "Nom et prénom", phone: "Téléphone portable", email: "E-mail (facultatif)",
    consent: "J'accepte le traitement de mes données pour la carte de fidélité.", privacy: "Lire la politique de confidentialité",
    submit: "Créer la carte", waiting: "Création en cours…", ready: "Votre carte est prête.",
    wallet: "Ajouter à Google Wallet", invalid: "Vérifiez vos coordonnées et votre consentement.",
    exists: "Une carte existe déjà pour ce numéro : adressez-vous au personnel.",
    created: "Votre carte est créée, mais pas encore disponible dans Wallet. Adressez-vous au personnel.",
    failed: "La demande n'a pas pu être terminée. Si vous l'avez déjà envoyée, adressez-vous au personnel.",
    home: "Accueil",
  },
};

export const walletBadges: Record<SiteLanguage, string> = {
  it: "/wallet/it_add_to_google_wallet_add-wallet-badge.svg",
  en: "/wallet/enGB_add_to_google_wallet_add-wallet-badge.svg",
  es: "/wallet/esES_add_to_google_wallet_add-wallet-badge.svg",
  fr: "/wallet/frFR_add_to_google_wallet_add-wallet-badge.svg",
};
