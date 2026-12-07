import { DailyHours } from '../../database/entities/daily-hours.entity';
import { DailyHoursRange } from '../../database/entities/daily-hours-range.entity';
import { IDEAS, isQuietDay, pickIdea, QuietDaysService, quietDayMessage } from './quiet-days.service';

function makeService(opts: { ranges?: { open_time: string; close_time: string }[] | null; bookings?: { id: number; group_id: string | null; start_time: string; end_time: string }[] }) {
  const repos: Record<string, unknown> = {
    [DailyHours.name]: { findOne: jest.fn().mockResolvedValue(opts.ranges === null ? null : { date: 'x', is_closed: false }) },
    [DailyHoursRange.name]: { find: jest.fn().mockResolvedValue(opts.ranges ?? []) },
  };
  const dataSource = {
    getRepository: (entity: { name: string }) => repos[entity.name],
    query: jest.fn().mockResolvedValue(opts.bookings ?? []),
  };
  const pushService = { notifyAdmins: jest.fn().mockResolvedValue(undefined) };
  return { service: new QuietDaysService(dataSource as any, pushService as any), pushService, dataSource };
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

  it('writes a short, motivating notification', () => {
    const msg = quietDayMessage({
      date: '2099-03-12',
      openMinutes: 540,
      bookedMinutes: 60,
      appointments: [{ start: '10:00', end: '11:00' }],
      freeWindows: [{ start: '11:00', end: '18:00' }],
    });
    expect(msg.title).toMatch(/aujourd’hui \([a-zé]+ 12 mars\)$|l’activité \([a-zé]+ 12 mars\)$/);
    expect(msg.body).toContain('Un seul rendez-vous (10:00–11:00) sur 9 h d\'ouverture.');
    expect(msg.body).toContain('Libre : 11:00–18:00.');
    expect(msg.body).toContain('Idée : ');
    expect(msg.body).not.toContain('places dispo');
    expect(quietDayMessage({ date: '2099-03-12', openMinutes: 540, bookedMinutes: 0, appointments: [], freeWindows: [] }).body).toMatch(/^Aucun rendez-vous/);
  });

  it('every morning, notifies when the day itself is quiet', async () => {
    const { service, pushService, dataSource } = makeService({ ranges: FULL_DAY, bookings: [] });
    await service.notifyQuietToday(new Date('2099-03-12T08:00:00'));
    expect(dataSource.query).toHaveBeenCalledWith(expect.any(String), ['2099-03-12']);
    expect(pushService.notifyAdmins).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('12 mars'), url: '/admin' }));
  });

  it('stays silent when that day is well booked or closed', async () => {
    const busy = makeService({ ranges: FULL_DAY, bookings: [{ id: 1, group_id: null, start_time: '09:00', end_time: '13:00' }] });
    await busy.service.notifyQuietToday(new Date('2099-03-12T08:00:00'));
    expect(busy.pushService.notifyAdmins).not.toHaveBeenCalled();

    const closed = makeService({ ranges: null });
    await closed.service.notifyQuietToday(new Date('2099-03-12T08:00:00'));
    expect(closed.pushService.notifyAdmins).not.toHaveBeenCalled();
  });

  it('has many distinct ideas, and goes through all of them before repeating', () => {
    expect(IDEAS.length).toBeGreaterThanOrEqual(30);
    expect(new Set(IDEAS).size).toBe(IDEAS.length);
    const start = new Date('2099-01-01T12:00:00Z').getTime();
    const picked = Array.from({ length: IDEAS.length }, (_, i) => pickIdea(new Date(start + i * 86_400_000).toISOString().slice(0, 10)));
    expect(new Set(picked).size).toBe(IDEAS.length);
    expect(IDEAS.some((i) => i.includes('places dispo'))).toBe(false);
  });
});
