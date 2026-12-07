import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PushService } from '../push/push.service';
import { localDateString, toHHMM, toMinutes } from '../reservations/slots.util';
import { getEffectiveHoursForDate } from '../settings/daily-hours.util';

// Une journée ouverte est « calme » quand moins de 35 % des heures
// d'ouverture sont réservées et qu'il reste au moins 2 h de libre (ex. un
// seul rendez-vous de 10 h à 11 h sur une journée 9 h–18 h).
export const QUIET_FILL_RATIO = 0.35;
export const QUIET_MIN_FREE_MINUTES = 120;
// Prévenue 2 jours avant : le temps de publier et de remplir la journée.
export const QUIET_DAYS_AHEAD = 2;
// Créneaux libres cités dans la notification (pour une story « places dispo »).
const MIN_FREE_WINDOW_MINUTES = 60;

const IDEAS = [
  (day: string) => `publier une story « places dispo ${day} » sur Instagram`,
  () => 'filmer une vidéo avant/après de la dernière réalisation',
  () => "relancer une cliente qu'on n'a pas vue depuis quelques mois",
  () => 'poster un Reel des coulisses (matériel, préparation, déplacement à domicile)',
  () => 'partager un avis client récent en story',
  () => 'proposer un bon de dernière minute aux abonnées (Promotions → Bon en euros)',
];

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
  const label = dayLabel(load.date);
  const weekday = new Date(`${load.date}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long' });
  const count = load.appointments.length;
  const booked =
    count === 0
      ? "Aucun rendez-vous pour l'instant"
      : count === 1
        ? `Un seul rendez-vous (${load.appointments[0].start}–${load.appointments[0].end})`
        : `${count} rendez-vous seulement`;
  const free = load.freeWindows.slice(0, 2).map((w) => `${w.start}–${w.end}`).join(', ');
  const dayOfYear = Math.floor(new Date(`${load.date}T12:00:00`).getTime() / 86_400_000);
  const idea = IDEAS[dayOfYear % IDEAS.length](weekday);
  return {
    title: `${label.charAt(0).toUpperCase()}${label.slice(1)} est calme`,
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

  // Chaque matin à 9 h : si le surlendemain est une journée ouverte mais
  // calme, une notification propose une idée pour la remplir (story,
  // vidéo, relance). Une seule par journée, puisque chaque date n'est
  // regardée qu'une fois.
  @Cron('0 9 * * *', { timeZone: 'Europe/Paris' })
  async notifyUpcomingQuietDay(now = new Date()): Promise<void> {
    try {
      const target = new Date(now);
      target.setDate(target.getDate() + QUIET_DAYS_AHEAD);
      const load = await this.dayLoad(localDateString(target));
      if (!load || !isQuietDay(load)) return;
      await this.pushService.notifyAdmins({ ...quietDayMessage(load), url: '/admin' });
    } catch (err) {
      this.logger.error(`Quiet-day notification failed: ${(err as Error).message}`);
    }
  }
}
