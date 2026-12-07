import { DailyHours } from '../../database/entities/daily-hours.entity';
import { DailyHoursRange } from '../../database/entities/daily-hours-range.entity';
import { isQuietDay, QuietDaysService, quietDayMessage } from './quiet-days.service';

function makeService(opts: { ranges?: { open_time: string; close_time: string }[] | null; bookings?: { id: number; group_id: string | null; start_time: string; end_time: string; at_client_home?: boolean; travel_duration_minutes?: number | null }[]; alreadySent?: boolean; delivered?: number }) {
  const repos: Record<string, unknown> = {
    [DailyHours.name]: { findOne: jest.fn().mockResolvedValue(opts.ranges === null ? null : { date: 'x', is_closed: false }) },
    [DailyHoursRange.name]: { find: jest.fn().mockResolvedValue(opts.ranges ?? []) },
  };
  const dataSource = {
    getRepository: (entity: { name: string }) => repos[entity.name],
    query: jest.fn(async (sql: string) => {
      if (sql.includes('INSERT INTO quiet_day_notifications')) return opts.alreadySent ? [] : [{ date: 'x' }];
      if (sql.includes('SELECT idea_keys')) return [];
      if (sql.includes('pending_reservations')) return [{ unanswered_reviews: 2, open_days_ahead: 8 }];
      if (sql.includes('FROM products') || sql.includes('JOIN services')) return [];
      return opts.bookings ?? [];
    }),
  };
  const pushService = { notifyAdmins: jest.fn().mockResolvedValue(opts.delivered ?? 1) };
  const settingsService = { getTravelBufferMinutes: jest.fn().mockResolvedValue(45) };
  return { service: new QuietDaysService(dataSource as any, pushService as any, settingsService as any), pushService, dataSource, settingsService };
}

const FULL_DAY = [{ open_time: '09:00', close_time: '18:00' }];

describe('QuietDaysService', () => {
  it('measures a day with a single 10:00–11:00 appointment', async () => {
    const { service } = makeService({ ranges: FULL_DAY, bookings: [{ id: 1, group_id: 'g', start_time: '10:00', end_time: '11:00' }] });
    const load = await service.dayLoad('2099-03-12');
    expect(load).toEqual({
      date: '2099-03-12',
      openMinutes: 540,
      bookedMinutes: 60,
      appointments: [{ start: '10:00', end: '11:00' }],
      freeWindows: [
        { start: '09:00', end: '10:00' },
        { start: '11:00', end: '18:00' },
      ],
    });
    expect(isQuietDay(load!)).toBe(true);
  });

  it('counts the travel time around a home appointment as busy', async () => {
    const { service } = makeService({
      ranges: FULL_DAY,
      bookings: [{ id: 1, group_id: 'g', start_time: '10:00', end_time: '11:00', at_client_home: true, travel_duration_minutes: null }],
    });
    const load = await service.dayLoad('2099-03-12');
    // Tampon par défaut de 45 min : 9:15–11:45 bloqué ; 9:00–9:15 trop court pour être cité.
    expect(load!.bookedMinutes).toBe(150);
    expect(load!.appointments).toEqual([{ start: '10:00', end: '11:00' }]);
    expect(load!.freeWindows).toEqual([{ start: '11:45', end: '18:00' }]);
  });

  it("uses the booking's own travel time when it is known", async () => {
    const { service, settingsService } = makeService({
      ranges: FULL_DAY,
      bookings: [{ id: 1, group_id: 'g', start_time: '14:00', end_time: '15:00', at_client_home: true, travel_duration_minutes: 20 }],
    });
    const load = await service.dayLoad('2099-03-12');
    expect(load!.bookedMinutes).toBe(100);
    expect(load!.freeWindows).toEqual([{ start: '09:00', end: '13:40' }, { start: '15:20', end: '18:00' }]);
    expect(settingsService.getTravelBufferMinutes).toHaveBeenCalled();
  });

  it('counts guests booked back-to-back as one appointment', async () => {
    const { service } = makeService({
      ranges: FULL_DAY,
      bookings: [
        { id: 1, group_id: 'g', start_time: '10:00', end_time: '10:45' },
        { id: 2, group_id: 'g', start_time: '10:45', end_time: '11:15' },
      ],
    });
    const load = await service.dayLoad('2099-03-12');
    expect(load!.appointments).toEqual([{ start: '10:00', end: '11:15' }]);
    expect(load!.bookedMinutes).toBe(75);
  });

  it('ignores closed days and days that are not open', async () => {
    expect(await makeService({ ranges: null }).service.dayLoad('2099-03-12')).toBeNull();
    expect(await makeService({ ranges: [] }).service.dayLoad('2099-03-12')).toBeNull();
  });

  it('a busy day, or a short one with little free time, is not quiet', () => {
    expect(isQuietDay({ date: 'd', openMinutes: 540, bookedMinutes: 240, appointments: [], freeWindows: [] })).toBe(false);
    expect(isQuietDay({ date: 'd', openMinutes: 120, bookedMinutes: 30, appointments: [], freeWindows: [] })).toBe(false);
    expect(isQuietDay({ date: 'd', openMinutes: 180, bookedMinutes: 60, appointments: [], freeWindows: [] })).toBe(true);
  });

  it('writes a short notification with the idea, and the pending task if any', () => {
    const load = {
      date: '2099-03-12',
      openMinutes: 540,
      bookedMinutes: 60,
      appointments: [{ start: '10:00', end: '11:00' }],
      freeWindows: [{ start: '11:00', end: '18:00' }],
    };
    const msg = quietDayMessage(load, { key: 'k', text: 'filmer un tuto' }, { key: 't', text: 'répondre aux 2 avis récents restés sans réponse (Admin → Avis)' });
    expect(msg.title).toMatch(/\([a-zé]+ 12 mars\)$/);
    expect(msg.body).toBe(
      "Un seul rendez-vous (10:00–11:00) sur 9 h d'ouverture. Libre : 11:00–18:00. Idée : filmer un tuto. Au passage : répondre aux 2 avis récents restés sans réponse (Admin → Avis).",
    );
    expect(quietDayMessage({ ...load, appointments: [], bookedMinutes: 0 }, { key: 'k', text: 'x' }, null).body).toMatch(/^Aucun rendez-vous.*Idée : x\.$/);
  });

  it('every morning, notifies when the day itself is quiet', async () => {
    const { service, pushService, dataSource } = makeService({ ranges: FULL_DAY, bookings: [] });
    await service.notifyQuietToday(new Date('2099-03-12T08:00:00'));
    expect(dataSource.query).toHaveBeenCalledWith(expect.any(String), ['2099-03-12']);
    expect(pushService.notifyAdmins).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('12 mars'), body: expect.stringContaining('Au passage : répondre aux 2 avis récents'), url: '/admin' }),
    );
    expect(dataSource.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO quiet_day_notifications'), ['2099-03-12', expect.stringContaining('tache-avis-repondre')]);
  });

  it('forgets the record when the push fails, so the day is not lost', async () => {
    const { service, pushService, dataSource } = makeService({ ranges: FULL_DAY, bookings: [] });
    pushService.notifyAdmins.mockRejectedValueOnce(new Error('push down'));
    await service.notifyQuietToday(new Date('2099-03-12T08:00:00'));
    expect(dataSource.query).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM quiet_day_notifications'), ['2099-03-12']);
  });

  it('forgets the record when no device received it (push off, nobody subscribed)', async () => {
    const { service, dataSource } = makeService({ ranges: FULL_DAY, bookings: [], delivered: 0 });
    await service.notifyQuietToday(new Date('2099-03-12T08:00:00'));
    expect(dataSource.query).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM quiet_day_notifications'), ['2099-03-12']);
  });

  it('keeps the record once at least one device received it', async () => {
    const { service, dataSource } = makeService({ ranges: FULL_DAY, bookings: [] });
    await service.notifyQuietToday(new Date('2099-03-12T08:00:00'));
    expect(dataSource.query).not.toHaveBeenCalledWith(expect.stringContaining('DELETE FROM quiet_day_notifications'), expect.anything());
  });

  it('sends at most one notification per day', async () => {
    const { service, pushService } = makeService({ ranges: FULL_DAY, bookings: [], alreadySent: true });
    await service.notifyQuietToday(new Date('2099-03-12T08:00:00'));
    expect(pushService.notifyAdmins).not.toHaveBeenCalled();
  });

  it('stays silent when that day is well booked or closed', async () => {
    const busy = makeService({ ranges: FULL_DAY, bookings: [{ id: 1, group_id: null, start_time: '09:00', end_time: '13:00' }] });
    await busy.service.notifyQuietToday(new Date('2099-03-12T08:00:00'));
    expect(busy.pushService.notifyAdmins).not.toHaveBeenCalled();

    const closed = makeService({ ranges: null });
    await closed.service.notifyQuietToday(new Date('2099-03-12T08:00:00'));
    expect(closed.pushService.notifyAdmins).not.toHaveBeenCalled();
  });

});
