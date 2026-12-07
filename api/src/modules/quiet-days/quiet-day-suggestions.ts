import { REFERRAL_REFEREE_POINTS, REFERRAL_SPONSOR_POINTS } from '../rewards/loyalty.constants';

// Ce que le site sait de la situation au moment de la notification : chaque
// suggestion n'est proposée que si ces données la rendent utile.
export interface QuietDayContext {
  date: string; // AAAA-MM-JJ, le jour concerné
  longestFreeMinutes: number; // plus long créneau libre de la journée
  pendingReservations: number; // demandes de rendez-vous à confirmer
  unreadMessages: number; // messages de contact + conversations clientes non lus
  pendingReviews: number; // avis du site à valider
  unansweredReviews: number; // avis publiés récents sans réponse
  lowStock: string[]; // produits sous leur seuil d'alerte
  openDaysAhead: number; // jours ouverts sur les 14 prochains
  galleryDaysSinceLastPhoto: number | null;
  completedSinceLastPhoto: number;
  recentServices: string[]; // prestations terminées cette semaine
  recentClients: number; // clientes venues ces 14 derniers jours
  lapsedClients: number; // venues il y a 2 à 4 mois, pas revenues ni réservées
  loyalAccounts: number; // comptes avec au moins 3 rendez-vous terminés
}

export interface Suggestion {
  key: string;
  text: string;
}

// Au moins 2 h 30 d'affilée pour sortir faire de la prospection.
export const FIELD_MIN_FREE_MINUTES = 150;

const plural = (n: number, one: string, many: string) => (n > 1 ? many : one);

// Tâches concrètes en attente dans l'admin, par ordre d'importance.
export function pendingTasks(ctx: QuietDayContext): Suggestion[] {
  const tasks: Suggestion[] = [];
  if (ctx.pendingReservations > 0)
    tasks.push({
      key: 'tache-demandes',
      text: `confirmer ${ctx.pendingReservations === 1 ? 'la demande de rendez-vous en attente' : `les ${ctx.pendingReservations} demandes de rendez-vous en attente`}`,
    });
  if (ctx.unreadMessages > 0)
    tasks.push({ key: 'tache-messages', text: `répondre ${ctx.unreadMessages === 1 ? 'au message non lu' : `aux ${ctx.unreadMessages} messages non lus`} (Admin → Messages)` });
  if (ctx.pendingReviews > 0)
    tasks.push({ key: 'tache-avis-valider', text: `valider ${ctx.pendingReviews === 1 ? "l'avis en attente" : `les ${ctx.pendingReviews} avis en attente`} (Admin → Avis)` });
  if (ctx.unansweredReviews > 0)
    tasks.push({
      key: 'tache-avis-repondre',
      text: `répondre ${ctx.unansweredReviews === 1 ? "à l'avis récent resté sans réponse" : `aux ${ctx.unansweredReviews} avis récents restés sans réponse`} (Admin → Avis)`,
    });
  if (ctx.lowStock.length > 0)
    tasks.push({ key: 'tache-stock', text: `racheter ${plural(ctx.lowStock.length, 'le produit', 'les produits')} en stock bas : ${ctx.lowStock.join(', ')} (Admin → Stock)` });
  if (ctx.openDaysAhead < 5)
    tasks.push({
      key: 'tache-horaires',
      text: `ouvrir des créneaux : ${ctx.openDaysAhead === 0 ? 'aucun jour ouvert' : `seulement ${ctx.openDaysAhead} ${plural(ctx.openDaysAhead, 'jour ouvert', 'jours ouverts')}`} sur les 2 prochaines semaines (Admin → Horaires)`,
    });
  if (ctx.galleryDaysSinceLastPhoto !== null && ctx.galleryDaysSinceLastPhoto >= 30 && ctx.completedSinceLastPhoto >= 3)
    tasks.push({
      key: 'tache-galerie',
      text: `ajouter des photos à la galerie du site : rien de nouveau depuis ${Math.floor(ctx.galleryDaysSinceLastPhoto / 7)} semaines et ${ctx.completedSinceLastPhoto} rendez-vous (Admin → Galerie)`,
    });
  return tasks;
}

// Idées qui découlent de l'activité récente.
function situationalIdeas(ctx: QuietDayContext): Suggestion[] {
  const ideas: Suggestion[] = [];
  if (ctx.recentServices.length > 0)
    ideas.push({ key: 'idee-avant-apres-recent', text: `publier l'avant/après d'une prestation de la semaine (${ctx.recentServices.join(', ')})` });
  if (ctx.lapsedClients > 0)
    ideas.push({
      key: 'idee-relance-clientes',
      text: `relancer ${ctx.lapsedClients === 1 ? 'la cliente venue il y a 2 à 4 mois et pas revenue depuis' : `les ${ctx.lapsedClients} clientes venues il y a 2 à 4 mois et pas revenues depuis`} (Admin → Clients)`,
    });
  if (ctx.recentClients > 0)
    ideas.push({
      key: 'idee-rappel-avis',
      text: `envoyer un petit SMS ${ctx.recentClients === 1 ? 'à la cliente' : `aux ${ctx.recentClients} clientes`} des 2 dernières semaines pour leur rappeler de laisser un avis Google (l'e-mail de demande part déjà tout seul)`,
    });
  if (ctx.loyalAccounts > 0)
    ideas.push({
      key: 'idee-parrainage',
      text: `rappeler le parrainage ${ctx.loyalAccounts === 1 ? 'à la cliente fidèle' : `aux ${ctx.loyalAccounts} clientes fidèles`} qui ont un compte : ${REFERRAL_SPONSOR_POINTS} points pour elles, ${REFERRAL_REFEREE_POINTS} pour leur amie`,
    });
  if (Number(ctx.date.slice(8, 10)) <= 7)
    ideas.push({ key: 'idee-chiffres-mois', text: "faire le point sur le mois dernier : prestations qui marchent, chiffre d'affaires, visites du site (tableau de bord de l'admin)" });
  return ideas;
}

// Idées de saison : [début MM-JJ, fin MM-JJ] inclus (une période peut passer le 31 décembre).
const SEASONAL: { key: string; from: string; to: string; text: string }[] = [
  { key: 'saison-fetes', from: '11-20', to: '12-24', text: 'préparer un post coiffures et ongles de fêtes pour les soirées de fin d’année' },
  { key: 'saison-recap-annee', from: '12-26', to: '01-10', text: 'publier un récap des plus belles réalisations de l’année' },
  { key: 'saison-st-valentin', from: '01-25', to: '02-13', text: 'proposer un bon à offrir pour la Saint-Valentin (Promotions → Bon en euros)' },
  { key: 'saison-pro-mariage', from: '02-01', to: '04-30', text: 'contacter photographes et wedding planners avant la saison des mariages (forfait mariage)' },
  { key: 'saison-galas', from: '04-15', to: '06-20', text: 'contacter les écoles de danse du secteur pour les chignons des galas de fin d’année' },
  { key: 'saison-fete-meres', from: '05-01', to: '05-31', text: 'proposer un bon à offrir pour la fête des mères (Promotions → Bon en euros)' },
  { key: 'saison-mariees', from: '05-01', to: '09-30', text: 'publier une coiffure de mariée ou un chignon de cérémonie réalisé cette saison' },
  { key: 'saison-ete', from: '06-15', to: '08-15', text: 'partager des conseils pour protéger ses cheveux du soleil et du chlore' },
  { key: 'saison-rentree', from: '08-16', to: '09-20', text: 'mettre en avant les coupes de rentrée, enfants compris' },
  { key: 'saison-halloween', from: '10-01', to: '10-31', text: 'filmer un nail art d’Halloween' },
];

export function seasonalIdeas(date: string): Suggestion[] {
  const md = date.slice(5);
  return SEASONAL.filter((s) => (s.from <= s.to ? md >= s.from && md <= s.to : md >= s.from || md <= s.to)).map(({ key, text }) => ({ key, text }));
}

// Toujours pertinentes : contenu à faire chez soi, visibilité en ligne, progression.
const EVERGREEN: Suggestion[] = [
  { key: 'contenu-transformation', text: 'monter un Reel « transformation en 15 secondes » avec une réalisation récente' },
  { key: 'contenu-tuto', text: 'tourner un tuto court : un chignon simple ou une tresse facile à refaire chez soi' },
  { key: 'contenu-entretien', text: 'filmer des conseils pour faire durer sa couleur ou son semi-permanent' },
  { key: 'contenu-coulisses', text: 'tourner un Reel des coulisses : la préparation de la mallette avant un rendez-vous à domicile' },
  { key: 'contenu-presentation', text: 'se présenter face caméra : qui est Carla, les prestations, les villes où elle se déplace' },
  { key: 'contenu-faq', text: 'faire un post « les questions qu’on me pose le plus » (prix, durée, déplacement…)' },
  { key: 'contenu-tendances', text: 'préparer une vidéo sur les tendances couleur du moment' },
  { key: 'contenu-nail-art', text: 'filmer une pose d’ongles ou un nail art en accéléré' },
  { key: 'contenu-produits', text: 'photographier les produits utilisés et expliquer en story pourquoi ils sont choisis' },
  { key: 'contenu-sondage', text: 'lancer un sondage en story pour faire réagir les abonnées (balayage ou ombré ? ongles courts ou longs ?)' },
  { key: 'contenu-programmer', text: 'préparer et programmer les posts Instagram de la semaine' },
  { key: 'en-ligne-fiche-google', text: 'publier une actualité ou une photo sur la fiche Google' },
  { key: 'en-ligne-facebook', text: 'se présenter dans les groupes Facebook du quartier (Loos, Lille…) en respectant leurs règles' },
  { key: 'en-ligne-bio', text: 'mettre à jour la bio Instagram et les stories à la une (tarifs, avis, réalisations)' },
  { key: 'en-ligne-annuaire', text: 'vérifier sa fiche Pages Jaunes ou s’inscrire sur un annuaire local avec le lien du site' },
  { key: 'progres-formation', text: 'se former : regarder un tuto sur une technique ou une tendance à proposer' },
  { key: 'progres-entrainement', text: 's’entraîner sur une nouvelle technique avec une tête d’entraînement' },
];

// Prospection sur le terrain : seulement avec un long créneau libre.
const FIELD: Suggestion[] = [
  { key: 'terrain-commercants', text: 'aller déposer des cartes de visite et des flyers chez les commerçants du quartier (boulangerie, pharmacie, pressing…)' },
  { key: 'terrain-flyers', text: 'distribuer des flyers dans un quartier voisin pas encore couvert (boîtes sans « Stop pub »)' },
  { key: 'terrain-lieux', text: 'laisser des cartes de visite dans les lieux de passage : salle de sport, médiathèque, mairie…' },
  { key: 'terrain-seniors', text: 'présenter la coiffure à domicile à une résidence seniors ou un EHPAD du secteur' },
  { key: 'terrain-partenaire', text: 'proposer un échange de cartes à une esthéticienne ou une boutique du coin' },
  { key: 'terrain-annonces', text: 'afficher une annonce sur les tableaux des commerces (supérette, laverie, boulangerie)' },
];

export const ALL_STATIC_IDEAS = [...EVERGREEN, ...FIELD];

function dayIndex(date: string): number {
  return Math.floor(new Date(`${date}T12:00:00Z`).getTime() / 86_400_000);
}

// Choisit la tâche (s'il y en a une) et l'idée du jour.
// recent : clés envoyées lors des dernières notifications, la plus récente
// en premier — une idée ne revient pas tant qu'elle y figure ; une tâche
// pas plus d'une fois sur 3 notifications, sauf si rien d'autre.
export function chooseSuggestions(ctx: QuietDayContext, recent: string[][]): { idea: Suggestion; task: Suggestion | null } {
  const recentIdeas = new Set(recent.flat());
  const recentTasks = new Set(recent.slice(0, 3).flat());
  const day = dayIndex(ctx.date);

  const tasks = pendingTasks(ctx);
  const task = tasks.find((t) => !recentTasks.has(t.key)) ?? null;

  const timely = [...situationalIdeas(ctx), ...seasonalIdeas(ctx.date)].filter((i) => !recentIdeas.has(i.key));
  const general = [...EVERGREEN, ...(ctx.longestFreeMinutes >= FIELD_MIN_FREE_MINUTES ? FIELD : [])];
  const freshGeneral = general.filter((i) => !recentIdeas.has(i.key));

  // Une idée liée à l'actualité un jour sur deux quand il y en a, sinon une
  // idée générale pas encore vue récemment.
  let idea: Suggestion;
  if (timely.length > 0 && (day % 2 === 0 || freshGeneral.length === 0)) idea = timely[day % timely.length];
  else if (freshGeneral.length > 0) idea = freshGeneral[(day * 7) % freshGeneral.length];
  else idea = general[day % general.length];
  return { idea, task };
}
