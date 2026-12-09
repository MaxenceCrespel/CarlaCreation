import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { PageView } from '../../database/entities/page-view.entity';
import type { DeviceType, TrafficSource } from '../../database/entities/page-view.entity';

export type VisitorPeriod = 'w1' | 'm1' | 'm3';

// Jours calendaires couverts, aujourd'hui compris (3 mois = 13 semaines pleines).
const PERIOD_DAYS: Record<VisitorPeriod, number> = { w1: 7, m1: 30, m3: 91 };
const PERIOD_LABELS: Record<VisitorPeriod, string> = {
  w1: '7 derniers jours',
  m1: '30 derniers jours',
  m3: '3 derniers mois',
};

const PATH_LABELS: Record<string, string> = {
  '/': 'Accueil',
  '/services': 'Prestations',
  '/gallery': 'Galerie',
  '/booking': 'Réservation',
  '/contact': 'Contact',
  '/coiffeuse-a-domicile': 'Coiffeuse à domicile',
  '/a-propos': 'À propos',
  '/mon-rendez-vous': 'Gestion de rendez-vous',
};

const SOURCE_LABELS: Record<TrafficSource, string> = {
  search: 'Moteurs de recherche',
  ai: 'Assistants IA',
  direct: 'Accès direct',
  social: 'Réseaux sociaux',
  other: 'Autres sites',
};

const DEVICE_LABELS: Record<DeviceType, string> = {
  mobile: 'Mobile',
  desktop: 'Ordinateur',
  tablet: 'Tablette',
};

// Every reservation under /mon-rendez-vous/:groupId has a distinct URL —
// bucket them together so they don't drown out the real pages in "Pages
// les plus vues".
export function normalizePath(path: string): string {
  if (path.startsWith('/mon-rendez-vous/')) return '/mon-rendez-vous';
  return path;
}

function pathLabel(path: string): string {
  return PATH_LABELS[path] || path;
}

export function classifySource(referrer: string | undefined, publicOrigin: string): TrafficSource {
  if (!referrer) return 'direct';
  let host: string;
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    return 'other';
  }
  let originHost = '';
  try {
    originHost = new URL(publicOrigin).hostname.toLowerCase();
  } catch {
    // PUBLIC_ORIGIN misconfigured — fall through, treat as external.
  }
  if (host === originHost) return 'direct';

  // Avant les moteurs : gemini.google.com contient « google. ».
  const assistants = ['chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'gemini.google.com', 'copilot.microsoft.com', 'claude.ai', 'chat.mistral.ai'];
  if (assistants.some((s) => host === s || host.endsWith(`.${s}`))) return 'ai';

  const searchEngines = ['google.', 'bing.com', 'duckduckgo.com', 'yahoo.', 'qwant.com', 'ecosia.org'];
  if (searchEngines.some((s) => host.includes(s))) return 'search';

  const social = ['facebook.com', 'instagram.com', 'tiktok.com', 'twitter.com', 'x.com', 'linkedin.com', 'pinterest.'];
  if (social.some((s) => host.includes(s))) return 'social';

  return 'other';
}

export function classifyDevice(userAgent: string | undefined): DeviceType {
  if (!userAgent) return 'desktop';
  const ua = userAgent.toLowerCase();
  if (/ipad|tablet|kindle|playbook|silk/.test(ua) && !/mobile/.test(ua)) return 'tablet';
  if (/mobi|iphone|ipod|android.*mobile|blackberry|opera mini|iemobile/.test(ua)) return 'mobile';
  return 'desktop';
}

export interface ProvenanceRow {
  key: string;
  // true : lien marqué (?source=…), donc certain, avec ses réservations ;
  // false : déduit du site précédent (recherche, réseaux, direct…).
  link: boolean;
  name: string | null; // libellé des provenances déduites ; les liens sont nommés côté admin
  visits: number;
  pct: number;
  bookings: number | null;
}

// Provenance de chaque visite : le lien marqué quand il y en a un (plus
// précis), sinon la source déduite du site précédent. Une ligne par lien,
// y compris un lien sans visite mais avec des réservations ; triées par
// visites puis réservations.
export function buildProvenance(
  linkVisits: Map<string, number>,
  sourceVisits: Map<TrafficSource, number>,
  bookings: Map<string, number>,
  sessionCount: number,
): ProvenanceRow[] {
  const pct = (n: number) => (sessionCount > 0 ? round1((n / sessionCount) * 100) : 0);
  const links = [...new Set([...linkVisits.keys(), ...bookings.keys()])].map((key) => ({
    key,
    link: true,
    name: null,
    visits: linkVisits.get(key) ?? 0,
    pct: pct(linkVisits.get(key) ?? 0),
    bookings: bookings.get(key) ?? 0,
  }));
  const deduced = (Object.keys(SOURCE_LABELS) as TrafficSource[])
    .filter((key) => (sourceVisits.get(key) ?? 0) > 0)
    .map((key) => ({ key, link: false, name: SOURCE_LABELS[key], visits: sourceVisits.get(key)!, pct: pct(sourceVisits.get(key)!), bookings: null }));
  return [...links, ...deduced].sort((x, y) => y.visits - x.visits || (y.bookings ?? 0) - (x.bookings ?? 0) || x.key.localeCompare(y.key));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function pctChange(current: number, previous: number): number | null {
  if (!previous) return null;
  return round1(((current - previous) / previous) * 100);
}

// Local calendar day, honouring process.env.TZ (set to Europe/Paris at
// startup — see config.ts) rather than UTC.
function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Minuit local du jour `d` décalé de `offset` jours (sans souci de changement d'heure).
function localMidnight(d: Date, offset = 0): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset);
}

function parseDayKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// Nombre de jours calendaires entre deux dates locales.
function dayDiff(start: Date, d: Date): number {
  return Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) / 86_400_000);
}

export interface DayRange {
  from: string; // YYYY-MM-DD, inclus
  to: string; // YYYY-MM-DD, inclus
}

interface RawRow {
  path: string;
  visitor_id: string;
  source: TrafficSource;
  device: DeviceType;
  campaign: string | null;
  created_at: Date;
}

@Injectable()
export class AnalyticsService {
  constructor(
    @InjectRepository(PageView) private readonly pageViewRepo: Repository<PageView>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async record(path: string, visitorId: string, source: TrafficSource, device: DeviceType, campaign: string | null = null): Promise<void> {
    const view = this.pageViewRepo.create({ path: normalizePath(path), visitor_id: visitorId, source, device, campaign });
    await this.pageViewRepo.save(view);
  }

  // Le graphique couvre toujours la période ; les chiffres (tuiles, pages,
  // sources, liens, appareils) portent sur `range` quand un jour ou une
  // semaine du graphique est choisi, sinon sur toute la période.
  async getStats(period: VisitorPeriod, range?: DayRange) {
    if (!PERIOD_DAYS[period]) {
      throw new BadRequestException('Période invalide.');
    }
    const days = PERIOD_DAYS[period];
    const now = new Date();
    const periodFrom = localMidnight(now, -(days - 1));

    let from = periodFrom;
    let to = now;
    let prevFrom = localMidnight(periodFrom, -days);
    let prevTo = new Date(now.getTime() - days * 86_400_000);
    if (range) {
      const start = parseDayKey(range.from);
      const length = dayDiff(start, parseDayKey(range.to)) + 1;
      from = start;
      to = localMidnight(start, length);
      if (to > now) to = now;
      prevFrom = localMidnight(start, -length);
      prevTo = start;
    }

    const [periodRows, currentRows, previousRows, bookingsBySource] = await Promise.all([
      this.fetchRows(periodFrom, now),
      range ? this.fetchRows(from, to) : Promise.resolve(null),
      this.fetchRows(prevFrom, prevTo),
      this.fetchBookingsBySource(from, to),
    ]);

    const current = this.aggregate(currentRows ?? periodRows);
    const previous = this.aggregate(previousRows);

    return {
      period: { key: period, label: PERIOD_LABELS[period], from: periodFrom.toISOString(), to: now.toISOString() },
      range: range ?? null,
      kpis: {
        uniqueVisitors: current.uniqueVisitors,
        uniqueVisitorsDeltaPct: pctChange(current.uniqueVisitors, previous.uniqueVisitors),
        pageViews: current.pageViews,
        pageViewsDeltaPct: pctChange(current.pageViews, previous.pageViews),
        pagesPerVisit: current.pagesPerVisit,
        bounceRatePercent: current.bounceRatePercent,
        bounceRateDeltaPts:
          current.bounceRatePercent !== null && previous.bounceRatePercent !== null
            ? round1(current.bounceRatePercent - previous.bounceRatePercent)
            : null,
      },
      chart: this.buildChart(periodRows, period, periodFrom),
      topPages: current.topPages,

      devices: current.devices,
      provenance: buildProvenance(current.linkVisits, current.sourceVisits, bookingsBySource, current.sessionCount),
    };
  }

  // Réservations en ligne (une par groupe) arrivées par un lien marqué,
  // hors réservations annulées ou refusées.
  private async fetchBookingsBySource(from: Date, to: Date): Promise<Map<string, number>> {
    const rows: { source: string; bookings: number }[] = await this.dataSource.query(
      `SELECT source, COUNT(DISTINCT COALESCE(group_id::text, id::text))::int AS bookings FROM reservations
       WHERE source IS NOT NULL AND status NOT IN ('cancelled', 'refused') AND created_at >= $1 AND created_at < $2
       GROUP BY source`,
      [from.toISOString(), to.toISOString()],
    );
    return new Map(rows.map((r) => [r.source, Number(r.bookings)]));
  }

  private async fetchRows(from: Date, to: Date): Promise<RawRow[]> {
    return this.dataSource.query(
      `SELECT path, visitor_id, source, device, campaign, created_at FROM page_views WHERE created_at >= $1 AND created_at < $2`,
      [from.toISOString(), to.toISOString()],
    );
  }

  // A "visit"/session is (visitor, calendar day) — no in-app event stream
  // to derive real 30-minute sessions from, and for a small local-business
  // site a same-day revisit is already a reasonable proxy for "one visit".
  private aggregate(rows: RawRow[]) {
    const pageViews = rows.length;
    const uniqueVisitors = new Set(rows.map((r) => r.visitor_id)).size;

    const sessions = new Map<string, RawRow[]>();
    for (const r of rows) {
      const key = `${r.visitor_id}|${localDayKey(new Date(r.created_at))}`;
      const list = sessions.get(key);
      if (list) list.push(r);
      else sessions.set(key, [r]);
    }
    const sessionCount = sessions.size;

    let bounced = 0;
    const sourceVisits = new Map<TrafficSource, number>();
    const deviceCounts = new Map<DeviceType, number>();
    const linkVisits = new Map<string, number>();
    for (const sessionRows of sessions.values()) {
      if (sessionRows.length === 1) bounced += 1;
      // First event of the session decides its source/device — a referrer
      // only means anything on the way in.
      const first = sessionRows.reduce((a, b) => (new Date(a.created_at) <= new Date(b.created_at) ? a : b));
      deviceCounts.set(first.device, (deviceCounts.get(first.device) ?? 0) + 1);
      // Le lien marqué est renvoyé à chaque page de la visite : le premier
      // trouvé suffit, et il prime sur la source déduite du site précédent.
      const campaign = sessionRows.find((r) => r.campaign)?.campaign;
      if (campaign) linkVisits.set(campaign, (linkVisits.get(campaign) ?? 0) + 1);
      else sourceVisits.set(first.source, (sourceVisits.get(first.source) ?? 0) + 1);
    }

    const pathCounts = new Map<string, number>();
    for (const r of rows) {
      pathCounts.set(r.path, (pathCounts.get(r.path) ?? 0) + 1);
    }
    const topPages = [...pathCounts.entries()]
      .map(([path, count]) => ({ path, label: pathLabel(path), count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    const devices = (Object.keys(DEVICE_LABELS) as DeviceType[])
      .map((key) => ({ name: DEVICE_LABELS[key], pct: sessionCount > 0 ? round1(((deviceCounts.get(key) ?? 0) / sessionCount) * 100) : 0 }))
      .filter((d) => d.pct > 0);

    return {
      uniqueVisitors,
      pageViews,
      pagesPerVisit: sessionCount > 0 ? round1(pageViews / sessionCount) : 0,
      bounceRatePercent: sessionCount > 0 ? round1((bounced / sessionCount) * 100) : null,
      topPages,
      devices,
      sessionCount,
      linkVisits,
      sourceVisits,
    };
  }

  // Le graphique compte des visites (pas des pages vues), par jour
  // calendaire (ou par semaine de 7 jours sur 3 mois), du plus ancien à
  // aujourd'hui. Chaque barre donne ses dates pour pouvoir filtrer dessus.
  private buildChart(rows: RawRow[], period: VisitorPeriod, start: Date) {
    const sessionDays = new Set<string>();
    const firstSeen: Date[] = [];
    for (const r of rows) {
      const created = new Date(r.created_at);
      const key = `${r.visitor_id}|${localDayKey(created)}`;
      if (!sessionDays.has(key)) {
        sessionDays.add(key);
        firstSeen.push(created);
      }
    }

    const step = period === 'm3' ? 7 : 1;
    const size = PERIOD_DAYS[period] / step;
    const counts = new Array(size).fill(0);
    for (const created of firstSeen) {
      const idx = Math.floor(dayDiff(start, created) / step);
      if (idx >= 0 && idx < size) counts[idx] += 1;
    }
    const buckets = counts.map((_, i) => ({ from: localDayKey(localMidnight(start, i * step)), to: localDayKey(localMidnight(start, i * step + step - 1)) }));
    return { unit: period === 'm3' ? ('semaine' as const) : ('jour' as const), counts, buckets };
  }
}
