// Liens marqués : https://carlacreation.fr/?source=instagram (ou ?utm_source=…),
// que Carla place sur Instagram, Facebook, sa fiche Google… La valeur est
// gardée en mémoire le temps de la visite (aucun cookie ni stockage), envoyée
// avec les statistiques de visite et avec la réservation, puis retirée de
// l'adresse affichée pour qu'un lien recopié ne soit pas compté à tort.
const PATTERN = /^[a-z0-9][a-z0-9_-]{0,29}$/;
const TAG_PARAMS = ['source', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];

// Variantes courantes ramenées à un seul nom (même liste côté serveur :
// api/src/common/traffic-campaign.ts).
const ALIASES = { insta: 'instagram', ig: 'instagram', fb: 'facebook', google: 'gbp', 'fiche-google': 'gbp', maps: 'gbp', 'google-maps': 'gbp' };

let campaign = null;

export function normalizeCampaign(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (!PATTERN.test(value)) return null;
  return ALIASES[value] ?? value;
}

// À appeler une fois, avant le premier rendu (main.jsx).
export function captureCampaign() {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  const found = normalizeCampaign(url.searchParams.get('source') ?? url.searchParams.get('utm_source'));
  if (found) campaign = found;
  if (TAG_PARAMS.some((p) => url.searchParams.has(p))) {
    TAG_PARAMS.forEach((p) => url.searchParams.delete(p));
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }
}

export const getCampaign = () => campaign;

const LABELS = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  gbp: 'Fiche Google',
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  email: 'E-mail',
  flyer: 'Flyer',
  'carte-visite': 'Carte de visite',
  pagesjaunes: 'Pages Jaunes',
};

export function campaignLabel(source) {
  if (!source) return '';
  return LABELS[source] ?? source.charAt(0).toUpperCase() + source.slice(1);
}
