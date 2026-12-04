// Provenance d'un lien marqué : https://carlacreation.fr/?source=instagram
// (ou ?utm_source=…). Placé par Carla sur Instagram, Facebook, la fiche
// Google… pour savoir d'où viennent visites et réservations. Juste un mot
// court, en minuscules ; toute autre valeur est ignorée.
const CAMPAIGN_PATTERN = /^[a-z0-9][a-z0-9_-]{0,29}$/;
// Variantes courantes ramenées à un seul nom, pour ne pas éclater les statistiques.
const ALIASES: Record<string, string> = { insta: 'instagram', ig: 'instagram', fb: 'facebook', google: 'gbp', 'fiche-google': 'gbp', maps: 'gbp', 'google-maps': 'gbp' };

export function normalizeCampaign(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (!CAMPAIGN_PATTERN.test(value)) return null;
  return ALIASES[value] ?? value;
}
