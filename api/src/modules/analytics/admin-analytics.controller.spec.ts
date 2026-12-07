import { BadRequestException } from '@nestjs/common';
import { AdminAnalyticsController } from './admin-analytics.controller';
import { AnalyticsService } from './analytics.service';

describe('AdminAnalyticsController', () => {
  const getStats = jest.fn().mockResolvedValue({});
  const controller = new AdminAnalyticsController({ getStats } as unknown as AnalyticsService);

  beforeEach(() => getStats.mockClear());

  it('passes a chosen day through to the service', async () => {
    await controller.getStats('m1', '2026-12-03', '2026-12-03');
    expect(getStats).toHaveBeenCalledWith('m1', { from: '2026-12-03', to: '2026-12-03' });
  });

  it('uses the whole period when no dates are given', async () => {
    await controller.getStats('w1');
    expect(getStats).toHaveBeenCalledWith('w1');
  });

  it.each([
    ['2026-12-03', undefined],
    ['2026-02-30', '2026-02-30'],
    ['2026-12-05', '2026-12-03'],
    ['2026-01-01', '2026-03-01'],
    ['03/12/2026', '03/12/2026'],
  ])('rejects invalid dates %s → %s', (from, to) => {
    expect(() => controller.getStats('m1', from, to)).toThrow(BadRequestException);
  });
});
