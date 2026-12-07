import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PushService } from '../push/push.service';
import { REFERRAL_REFEREE_POINTS, REFERRAL_SPONSOR_POINTS } from '../rewards/loyalty.constants';
import { localDateString, toHHMM, toMinutes } from '../reservations/slots.util';
import { getEffectiveHoursForDate } from '../settings/daily-hours.util';

// Une journée ouverte est « calme » quand moins de 35 % des heures
// d'ouverture sont réservées et qu'il reste au moins 2 h de libre (ex. un
// seul rendez-vous de 10 h à 11 h sur une journée 9 h–18 h).
export const QUIET_FILL_RATIO = 0.35;
export const QUIET_MIN_FREE_MINUTES = 120;
// Créneaux libres cités dans la notification : le temps disponible pour
// sortir ou créer du contenu.
const MIN_FREE_WINDOW_MINUTES = 60;

// Idées pour mettre à profit une journée calme, par famille. Le tirage
// (voir pickIdea) passe par toutes avant d'en répéter une, et change de
// famille d'un jour à l'autre.
export const IDEAS: readonly string[] = [
  // Création de contenu (Instagram, TikTok, Facebook)
  'filmer une vidéo avant/après de la dernière réalisation',
  'monter un Reel « transformation en 15 secondes » avec une réalisation récente',
  'tourner un tuto court : un chignon simple ou une tresse facile à refaire chez soi',
  'filmer des conseils pour faire durer sa couleur ou son semi-permanent',
  'tourner un Reel des coulisses : la préparation de la mallette avant un rendez-vous à domicile',
  'se présenter face caméra : qui est Carla, les prestations, les villes où elle se déplace',
  'publier un carrousel des 3 dernières réalisations, avant/après',
  'faire un post « les questions qu’on me pose le plus » (prix, durée, déplacement…)',
  'préparer une vidéo sur les tendances couleur de la saison',
  'filmer une pose d’ongles ou un nail art en accéléré',
  'photographier les produits utilisés et expliquer en story pourquoi ils sont choisis',
  'lancer un sondage en story pour faire réagir les abonnées (balayage ou ombré ? ongles courts ou longs ?)',
  'préparer et programmer les posts Instagram de la semaine',
  // Prospection sur le terrain
  'aller déposer des cartes de visite et des flyers chez les commerçants du quartier (boulangerie, pharmacie, pressing…)',
  'distribuer des flyers dans un quartier voisin pas encore couvert (boîtes sans « Stop pub »)',
  'laisser des cartes de visite dans les lieux de passage : salle de sport, médiathèque, mairie…',
  'présenter la coiffure à domicile à une résidence seniors ou un EHPAD du secteur',
  'contacter une école de danse ou un club de gym pour les chignons de gala et de compétition',
  'se présenter aux photographes, wedding planners et boutiques de robes de mariée (forfait mariage)',
  'proposer un échange de cartes à une esthéticienne ou une boutique du coin',
  'afficher une annonce sur les tableaux des commerces (supérette, laverie, boulangerie)',
  // Fidélisation
  'relancer les clientes pas revues depuis 2 ou 3 mois (Admin → Clients)',
  'demander un avis Google aux clientes des dernières semaines',
  `rappeler le parrainage aux clientes fidèles : ${REFERRAL_SPONSOR_POINTS} points pour elles, ${REFERRAL_REFEREE_POINTS} pour leur amie`,
  'envoyer un petit message aux clientes récentes pour savoir si elles sont contentes du résultat',
  // Visibilité en ligne
  'publier une actualité ou une photo sur la fiche Google',
  'ajouter les dernières réalisations dans la galerie du site (Admin → Galerie)',
  'répondre aux avis Google récents',
  'se présenter dans les groupes Facebook du quartier (Loos, Lille…) en respectant leurs règles',
  'mettre à jour la bio Instagram et les stories à la une (tarifs, avis, réalisations)',
  'vérifier sa fiche Pages Jaunes ou s’inscrire sur un annuaire local avec le lien du site',
  // Organisation et progression
  'faire l’inventaire des produits et préparer la prochaine commande (Admin → Stock)',
  'ouvrir les créneaux des semaines à venir (Admin → Horaires)',
  'se former : regarder un tuto sur une technique ou une tendance à proposer',
  's’entraîner sur une nouvelle technique avec une tête d’entraînement',
  'faire le point sur les chiffres du mois et les prestations qui marchent le mieux (tableau de bord de l’admin)',
];

const TITLES = [
  'Journée calme aujourd’hui',
  'Planning léger aujourd’hui',
  'Du temps libre aujourd’hui',
  'Peu de rendez-vous aujourd’hui',
  'Une journée pour faire grandir l’activité',
];

// Pas premier avec IDEAS.length : 36 jours d'affilée donnent 36 idées
// différentes, et deux jours de suite tombent dans des familles éloignées.
const IDEA_STRIDE = 11;

function dayIndex(date: string): number {
  return Math.floor(new Date(`${date}T12:00:00Z`).getTime() / 86_400_000);
}

export function pickIdea(date: string): string {
  return IDEAS[(dayIndex(date) * IDEA_STRIDE) % IDEAS.length];
}

export interface DayLoad {
  date: string;
  openMinutes: number;
  bookedMinutes: number;
  appointments: { start: string; end: string }[];
  freeWindows: { start: string; end: string }[];
}

type Interval = { start: number; end: number };

function mergeIntervals(list: Interval[]): Interval[] {
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const i of sorted) {
    const last = merged[merged.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else merged.push({ ...i });
  }
  return merged;
}

export function isQuietDay(load: DayLoad): boolean {
  if (load.openMinutes === 0) return false;
  return load.bookedMinutes < load.openMinutes * QUIET_FILL_RATIO && load.openMinutes - load.bookedMinutes >= QUIET_MIN_FREE_MINUTES;
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

function dayLabel(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}

export function quietDayMessage(load: DayLoad): { title: string; body: string } {
  const count = load.appointments.length;
  const booked =
    count === 0
      ? "Aucun rendez-vous pour l'instant"
      : count === 1
        ? `Un seul rendez-vous (${load.appointments[0].start}–${load.appointments[0].end})`
        : `${count} rendez-vous seulement`;
  const free = load.freeWindows.slice(0, 2).map((w) => `${w.start}–${w.end}`).join(', ');
  const idea = pickIdea(load.date);
  return {
    title: `${TITLES[dayIndex(load.date) % TITLES.length]} (${dayLabel(load.date)})`,
    body: `${booked} sur ${formatDuration(load.openMinutes)} d'ouverture.${free ? ` Libre : ${free}.` : ''} Idée : ${idea}.`,
  };
}

@Injectable()
export class QuietDaysService {
  private readonly logger = new Logger(QuietDaysService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly pushService: PushService,
  ) {}

  // Charge d'une journée : null si elle est fermée (ou pas ouverte dans les horaires).
  async dayLoad(date: string): Promise<DayLoad | null> {
    const hours = await getEffectiveHoursForDate(this.dataSource, date);
    if (hours.isClosed || hours.ranges.length === 0) return null;
    const open = hours.ranges.map((r) => ({ start: toMinutes(r.openTime), end: toMinutes(r.closeTime) }));

    const rows: { start_time: string; end_time: string; group_id: string | null; id: number }[] = await this.dataSource.query(
      `SELECT id, group_id, start_time, end_time FROM reservations
       WHERE reservation_date = $1 AND status NOT IN ('cancelled', 'refused')
       ORDER BY start_time`,
      [date],
    );
    // Un rendez-vous = une réservation (plusieurs personnes à la suite comptent pour un).
    const byBooking = new Map<string, Interval>();
    for (const r of rows) {
      const key = r.group_id ?? `id:${r.id}`;
      const cur = byBooking.get(key);
      const start = toMinutes(r.start_time);
      const end = toMinutes(r.end_time);
      byBooking.set(key, cur ? { start: Math.min(cur.start, start), end: Math.max(cur.end, end) } : { start, end });
    }
    const busy = mergeIntervals([...byBooking.values()]);

    let openMinutes = 0;
    let bookedMinutes = 0;
    const freeWindows: { start: string; end: string }[] = [];
    for (const range of open) {
      openMinutes += range.end - range.start;
      let cursor = range.start;
      for (const b of busy) {
        const s = Math.max(b.start, range.start);
        const e = Math.min(b.end, range.end);
        if (e <= s) continue;
        bookedMinutes += e - s;
        if (s - cursor >= MIN_FREE_WINDOW_MINUTES) freeWindows.push({ start: toHHMM(cursor), end: toHHMM(s) });
        cursor = Math.max(cursor, e);
      }
      if (range.end - cursor >= MIN_FREE_WINDOW_MINUTES) freeWindows.push({ start: toHHMM(cursor), end: toHHMM(range.end) });
    }

    const appointments = [...byBooking.values()].sort((a, b) => a.start - b.start).map((i) => ({ start: toHHMM(i.start), end: toHHMM(i.end) }));
    return { date, openMinutes, bookedMinutes, appointments, freeWindows };
  }

  // Chaque matin à 8 h : si la journée est ouverte mais calme, une
  // notification le dit et propose une façon d'occuper le temps libre
  // (création de contenu, cartes de visite, flyers). Une seule par jour.
  @Cron('0 8 * * *', { timeZone: 'Europe/Paris' })
  async notifyQuietToday(now = new Date()): Promise<void> {
    try {
      const load = await this.dayLoad(localDateString(now));
      if (!load || !isQuietDay(load)) return;
      await this.pushService.notifyAdmins({ ...quietDayMessage(load), url: '/admin' });
    } catch (err) {
      this.logger.error(`Quiet-day notification failed: ${(err as Error).message}`);
    }
  }
}
