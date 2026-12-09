import type { Request, Response } from 'express';
import { AnalyticsService } from './analytics.service';
import { TrackController } from './track.controller';

describe('TrackController', () => {
  const record = jest.fn().mockResolvedValue(undefined);
  const controller = new TrackController({ record } as unknown as AnalyticsService);
  const res = { cookie: jest.fn() } as unknown as Response;
  // Comme en production : Referrer-Policy: no-referrer, donc la requête de
  // suivi elle-même ne porte jamais d'en-tête Referer.
  const req = (headers: Record<string, string> = {}) =>
    ({ cookies: { visitor_id: 'v1' }, get: (h: string) => headers[h.toLowerCase()] }) as unknown as Request;

  beforeEach(() => record.mockClear());

  it.each([
    ['https://chatgpt.com/', 'ai'],
    ['https://www.google.com/', 'search'],
    ['https://www.instagram.com/', 'social'],
    ['https://some-blog.example/', 'other'],
    [undefined, 'direct'],
    ['', 'direct'],
  ])('classifies the landing page referrer %s as %s', async (referrer, source) => {
    await controller.track({ path: '/', referrer }, req(), res);
    expect(record).toHaveBeenCalledWith('/', 'v1', source, expect.any(String), null);
  });

  it("ignores the beacon request's own Referer header (always the site itself)", async () => {
    await controller.track({ path: '/', referrer: 'https://chatgpt.com/' }, req({ referer: 'https://www.google.com/' }), res);
    expect(record).toHaveBeenCalledWith('/', 'v1', 'ai', expect.any(String), null);
  });
});
