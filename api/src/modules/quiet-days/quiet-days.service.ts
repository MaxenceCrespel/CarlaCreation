import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PushService } from '../push/push.service';
import { SettingsService } from '../settings/settings.service';
import { chooseSuggestions, QuietDayContext, Suggestion } from './quiet-day-suggestions';
import { effectiveInterval, localDateString, toHHMM, toMinutes } from '../reservations/slots.util';
import { getEffectiveHoursForDate } from '../settings/daily-hours.util';

// Une journée ouverte est « calme » quand moins de 35 % des heures
// d'ouverture sont réservées et qu'il reste au moins 2 h de libre (ex. un
// seul rendez-vous de 10 h à 11 h sur une journée 9 h–18 h).
export const QUIET_FILL_RATIO = 0.35;
export const QUIET_MIN_FREE_MINUTES = 120;
// Créneaux libres cités dans la notification : le temps disponible pour
// sortir ou créer du contenu.
const MIN_FREE_WINDOW_MINUTES = 60;
// Nombre de notifications passées prises en compte pour ne pas se répéter.
const RECENT_NOTIFICATIONS = 12;

const TITLES = [
  'Journée calme aujourd’hui',
  'Planning léger aujourd’hui',
  'Du temps libre aujourd’hui',
  'Peu de rendez-vous aujourd’hui',
  'Une journée pour faire grandir l’activité',
];

export interface DayLoad {
  date: string;
  openMinutes: number;
  bookedMinutes: number; // temps occupé, trajets à domicile compris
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

export function quietDayMessage(load: DayLoad, idea: Suggestion, task: Suggestion | null): { title: string; body: string } {
  const count = load.appointments.length;
  const booked =
    count === 0
      ? "Aucun rendez-vous pour l'instant"
      : count === 1
        ? `Un seul rendez-vous (${load.appointments[0].start}–${load.appointments[0].end})`
        : `${count} rendez-vous seulement`;
  const free = load.freeWindows.slice(0, 2).map((w) => `${w.start}–${w.end}`).join(', ');
  const titleIndex = Math.floor(new Date(`${load.date}T12:00:00Z`).getTime() / 86_400_000) % TITLES.length;
  return {
    title: `${TITLES[titleIndex]} (${dayLabel(load.date)})`,
    body:
      `${booked} sur ${formatDuration(load.openMinutes)} d'ouverture.${free ? ` Libre : ${free}.` : ''} Idée : ${idea.text}.` +
      (task ? ` Au passage : ${task.text}.` : ''),
  };
}

function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + days);
  return localDateString(d);
}

@Injectable()
export class QuietDaysService {
  private readonly logger = new Logger(QuietDaysService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly pushService: PushService,
    private readonly settingsService: SettingsService,
  ) {}

  // Charge d'une journée : null si elle est fermée (ou pas ouverte dans les horaires).
  async dayLoad(date: string): Promise<DayLoad | null> {
    const hours = await getEffectiveHoursForDate(this.dataSource, date);
    if (hours.isClosed || hours.ranges.length === 0) return null;
    const open = hours.ranges.map((r) => ({ start: toMinutes(r.openTime), end: toMinutes(r.closeTime) }));

    const rows: { start_time: string; end_time: string; group_id: string | null; id: number; at_client_home: boolean; travel_duration_minutes: number | null }[] =
      await this.dataSource.query(
        `SELECT id, group_id, start_time, end_time, at_client_home, travel_duration_minutes FROM reservations
         WHERE reservation_date = $1 AND status NOT IN ('cancelled', 'refused')
         ORDER BY start_time`,
        [date],
      );
    // Même règle que la prise de rendez-vous (slots.util.ts) : un rendez-vous
    // à domicile bloque aussi le trajet avant et après.
    const defaultBuffer = rows.some((r) => r.at_client_home) ? await this.settingsService.getTravelBufferMinutes() : 0;
    // Un rendez-vous = une réservation (plusieurs personnes à la suite comptent pour un).
    const byBooking = new Map<string, Interval>();
    const blocked: Interval[] = [];
    for (const r of rows) {
      const key = r.group_id ?? `id:${r.id}`;
      const cur = byBooking.get(key);
      const start = toMinutes(r.start_time);
      const end = toMinutes(r.end_time);
      byBooking.set(key, cur ? { start: Math.min(cur.start, start), end: Math.max(cur.end, end) } : { start, end });
      blocked.push(effectiveInterval(start, end, Boolean(r.at_client_home), r.travel_duration_minutes ?? defaultBuffer));
    }
    // Temps réellement occupé (trajets compris), pour le seuil et les créneaux libres.
    const busy = mergeIntervals(blocked);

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

  // Ce que le site sait de la situation (avis, messages, stock, clientes…),
  // pour ne proposer que des suggestions utiles ce jour-là.
  async context(load: DayLoad): Promise<QuietDayContext> {
    const today = load.date;
    const [row]: Record<string, number | null>[] = await this.dataSource.query(
      `SELECT
         (SELECT COUNT(DISTINCT COALESCE(group_id::text, id::text)) FROM reservations WHERE status = 'pending' AND reservation_date >= $1)::int AS pending_reservations,
         ((SELECT COUNT(*) FROM contact_messages WHERE is_read = false)
           + (SELECT COUNT(*) FROM client_messages WHERE sender = 'client' AND read_at IS NULL))::int AS unread_messages,
         (SELECT COUNT(*) FROM reviews WHERE status = 'pending')::int AS pending_reviews,
         (SELECT COUNT(*) FROM reviews WHERE status = 'approved' AND admin_reply IS NULL AND created_at >= now() - interval '60 days')::int AS unanswered_reviews,
         (SELECT COUNT(*) FROM daily_hours d WHERE d.date > $1 AND d.date <= $2 AND d.is_closed = false
            AND EXISTS (SELECT 1 FROM daily_hours_ranges r WHERE r.date = d.date))::int AS open_days_ahead,
         (SELECT EXTRACT(DAY FROM now() - MAX(created_at))::int FROM gallery) AS gallery_days,
         (SELECT COUNT(DISTINCT COALESCE(group_id::text, id::text)) FROM reservations
            WHERE status = 'completed' AND reservation_date < $1
              AND reservation_date > COALESCE((SELECT to_char(MAX(created_at), 'YYYY-MM-DD') FROM gallery), '0000-00-00'))::int AS completed_since_photo,
         (SELECT COUNT(DISTINCT lower(client_email)) FROM reservations
            WHERE status = 'completed' AND client_email <> '' AND reservation_date >= $3 AND reservation_date < $1)::int AS recent_clients,
         (SELECT COUNT(*) FROM (
            SELECT MAX(reservation_date) AS last FROM reservations
            WHERE client_email <> '' AND status NOT IN ('cancelled', 'refused')
            GROUP BY lower(client_email)) t
          WHERE t.last >= $4 AND t.last < $5)::int AS lapsed_clients,
         (SELECT COUNT(*) FROM clients c WHERE c.password_hash IS NOT NULL
            AND (SELECT COUNT(DISTINCT COALESCE(r.group_id::text, r.id::text)) FROM reservations r WHERE r.client_id = c.id AND r.status = 'completed') >= 3)::int AS loyal_accounts`,
      [today, shiftDate(today, 14), shiftDate(today, -14), shiftDate(today, -120), shiftDate(today, -60)],
    );
    const lowStock: { name: string }[] = await this.dataSource.query(
      `SELECT name FROM products WHERE low_stock_threshold > 0 AND quantity <= low_stock_threshold ORDER BY quantity ASC LIMIT 3`,
    );
    const services: { name: string }[] = await this.dataSource.query(
      `SELECT s.name FROM reservations r JOIN services s ON s.id = r.service_id
       WHERE r.status = 'completed' AND r.reservation_date >= $1 AND r.reservation_date < $2
       GROUP BY s.name ORDER BY COUNT(*) DESC LIMIT 2`,
      [shiftDate(today, -7), today],
    );
    const freeLengths = load.freeWindows.map((w) => toMinutes(w.end) - toMinutes(w.start));
    return {
      date: today,
      longestFreeMinutes: freeLengths.length ? Math.max(...freeLengths) : 0,
      pendingReservations: Number(row?.pending_reservations ?? 0),
      unreadMessages: Number(row?.unread_messages ?? 0),
      pendingReviews: Number(row?.pending_reviews ?? 0),
      unansweredReviews: Number(row?.unanswered_reviews ?? 0),
      lowStock: lowStock.map((p) => p.name),
      openDaysAhead: Number(row?.open_days_ahead ?? 0),
      galleryDaysSinceLastPhoto: row?.gallery_days == null ? null : Number(row.gallery_days),
      completedSinceLastPhoto: Number(row?.completed_since_photo ?? 0),
      recentServices: services.map((s) => s.name),
      recentClients: Number(row?.recent_clients ?? 0),
      lapsedClients: Number(row?.lapsed_clients ?? 0),
      loyalAccounts: Number(row?.loyal_accounts ?? 0),
    };
  }

  // Chaque matin à 8 h : si la journée est ouverte mais calme, une
  // notification le dit et propose une idée adaptée à la situation, plus une
  // tâche en attente s'il y en a une. Chaque envoi est noté
  // (quiet_day_notifications) : un seul par jour, et pas de répétition.
  @Cron('0 8 * * *', { timeZone: 'Europe/Paris' })
  async notifyQuietToday(now = new Date()): Promise<void> {
    try {
      const load = await this.dayLoad(localDateString(now));
      if (!load || !isQuietDay(load)) return;

      const recentRows: { idea_keys: string }[] = await this.dataSource.query(
        `SELECT idea_keys FROM quiet_day_notifications ORDER BY date DESC LIMIT ${RECENT_NOTIFICATIONS}`,
      );
      const recent = recentRows.map((r) => r.idea_keys.split(',').filter(Boolean));
      const { idea, task } = chooseSuggestions(await this.context(load), recent);

      const keys = [idea.key, ...(task ? [task.key] : [])].join(',');
      const inserted: unknown[] = await this.dataSource.query(
        `INSERT INTO quiet_day_notifications (date, idea_keys) VALUES ($1, $2) ON CONFLICT (date) DO NOTHING RETURNING date`,
        [load.date, keys],
      );
      if (inserted.length === 0) return; // déjà envoyée aujourd'hui

      // Rien n'est parti (notifications désactivées, aucun appareil abonné,
      // envoi en échec) : on oublie l'enregistrement, pour ne pas compter
      // ces idées comme déjà proposées.
      let delivered = 0;
      try {
        delivered = await this.pushService.notifyAdmins({ ...quietDayMessage(load, idea, task), url: '/admin' });
      } finally {
        if (delivered === 0) await this.dataSource.query(`DELETE FROM quiet_day_notifications WHERE date = $1`, [load.date]);
      }
    } catch (err) {
      this.logger.error(`Quiet-day notification failed: ${(err as Error).message}`);
    }
  }
}
