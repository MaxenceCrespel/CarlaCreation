import { ALL_STATIC_IDEAS, chooseSuggestions, FIELD_MIN_FREE_MINUTES, pendingTasks, QuietDayContext, seasonalIdeas } from './quiet-day-suggestions';

// Une situation « rien à signaler » : aucune tâche, aucune idée liée à l'activité.
const CALM: QuietDayContext = {
  date: '2099-03-12',
  longestFreeMinutes: 420,
  pendingReservations: 0,
  unreadMessages: 0,
  pendingReviews: 0,
  unansweredReviews: 0,
  lowStock: [],
  openDaysAhead: 8,
  galleryDaysSinceLastPhoto: 5,
  completedSinceLastPhoto: 0,
  recentServices: [],
  recentClients: 0,
  lapsedClients: 0,
  loyalAccounts: 0,
};

describe('quiet-day suggestions', () => {
  it('proposes no task when nothing is waiting', () => {
    expect(pendingTasks(CALM)).toEqual([]);
  });

  it('asks to answer reviews only when some are left unanswered, with the real count', () => {
    expect(pendingTasks(CALM).some((t) => t.key === 'tache-avis-repondre')).toBe(false);
    const tasks = pendingTasks({ ...CALM, unansweredReviews: 2 });
    expect(tasks).toEqual([{ key: 'tache-avis-repondre', text: 'répondre aux 2 avis récents restés sans réponse (Admin → Avis)' }]);
    expect(pendingTasks({ ...CALM, unansweredReviews: 1 })[0].text).toBe("répondre à l'avis récent resté sans réponse (Admin → Avis)");
  });

  it('turns each real situation into a precise task, most important first', () => {
    const tasks = pendingTasks({
      ...CALM,
      pendingReservations: 1,
      unreadMessages: 3,
      pendingReviews: 1,
      lowStock: ['Shampoing', 'Vernis rouge'],
      openDaysAhead: 2,
      galleryDaysSinceLastPhoto: 45,
      completedSinceLastPhoto: 6,
    });
    expect(tasks.map((t) => t.key)).toEqual(['tache-demandes', 'tache-messages', 'tache-avis-valider', 'tache-stock', 'tache-horaires', 'tache-galerie']);
    expect(tasks[3].text).toContain('Shampoing, Vernis rouge');
    expect(tasks[4].text).toContain('seulement 2 jours ouverts');
    expect(tasks[5].text).toContain('6 semaines et 6 rendez-vous');
  });

  it('does not nag about the gallery without new appointments since the last photo', () => {
    expect(pendingTasks({ ...CALM, galleryDaysSinceLastPhoto: 90, completedSinceLastPhoto: 1 })).toEqual([]);
  });

  it('only suggests field prospecting with a long enough free slot', () => {
    const field = new Set(['terrain-commercants', 'terrain-flyers', 'terrain-lieux', 'terrain-seniors', 'terrain-partenaire', 'terrain-annonces']);
    for (let d = 1; d <= 28; d += 1) {
      const date = `2099-03-${String(d).padStart(2, '0')}`;
      const short = chooseSuggestions({ ...CALM, date, longestFreeMinutes: FIELD_MIN_FREE_MINUTES - 1 }, []);
      expect(field.has(short.idea.key)).toBe(false);
    }
    const days = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2099, 2, 1 + i)).toISOString().slice(0, 10));
    const ideas = days.map((date) => chooseSuggestions({ ...CALM, date }, []).idea.key);
    expect(ideas.some((k) => field.has(k))).toBe(true);
  });

  it('builds ideas from the recent activity, with real names and counts', () => {
    const ctx = { ...CALM, date: '2099-03-12', recentServices: ['Balayage', 'Pose gel'], lapsedClients: 4 };
    const picks = new Set(
      Array.from({ length: 8 }, (_, i) => chooseSuggestions({ ...ctx, date: `2099-03-${String(12 + i).padStart(2, '0')}` }, []).idea.text),
    );
    expect([...picks].some((t) => t.includes('(Balayage, Pose gel)'))).toBe(true);
    expect([...picks].some((t) => t.includes('les 4 clientes venues il y a 2 à 4 mois'))).toBe(true);
  });

  it('never repeats a recent idea, nor a task sent in the last 3 notifications', () => {
    const ctx = { ...CALM, unansweredReviews: 2, unreadMessages: 1 };
    const first = chooseSuggestions(ctx, []);
    expect(first.task?.key).toBe('tache-messages');
    const next = chooseSuggestions(ctx, [[first.idea.key, first.task!.key]]);
    expect(next.idea.key).not.toBe(first.idea.key);
    expect(next.task?.key).toBe('tache-avis-repondre');
  });

  it('goes through many different ideas over the weeks', () => {
    const recent: string[][] = [];
    const seen = new Set<string>();
    for (let i = 0; i < 30; i += 1) {
      const date = new Date(Date.UTC(2099, 2, 1 + i)).toISOString().slice(0, 10);
      const { idea } = chooseSuggestions({ ...CALM, date }, recent.slice(0, 12));
      seen.add(idea.key);
      recent.unshift([idea.key]);
    }
    expect(seen.size).toBeGreaterThanOrEqual(20);
    expect(new Set(ALL_STATIC_IDEAS.map((i) => i.key)).size).toBe(ALL_STATIC_IDEAS.length);
  });

  it('knows the season, including periods spanning new year', () => {
    expect(seasonalIdeas('2099-12-10').map((s) => s.key)).toEqual(['saison-fetes']);
    expect(seasonalIdeas('2099-01-05').map((s) => s.key)).toEqual(['saison-recap-annee']);
    expect(seasonalIdeas('2099-05-20').map((s) => s.key)).toEqual(['saison-galas', 'saison-fete-meres', 'saison-mariees']);
    expect(seasonalIdeas('2099-11-05')).toEqual([]);
  });
});
