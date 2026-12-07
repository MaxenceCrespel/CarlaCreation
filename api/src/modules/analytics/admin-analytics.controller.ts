import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../../common/admin-auth.guard';
import { AnalyticsService, VisitorPeriod } from './analytics.service';

const VALID_PERIODS: VisitorPeriod[] = ['w1', 'm1', 'm3'];
const MAX_RANGE_DAYS = 31;

// Jour réel au format YYYY-MM-DD.
function isDayKey(value: string | undefined): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function spanDays(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
}

@UseGuards(AdminAuthGuard)
@Controller('api/admin/visitors')
export class AdminAnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  // from/to (YYYY-MM-DD, inclus) : restreint les chiffres à un jour ou une
  // semaine choisis sur le graphique.
  @Get()
  getStats(@Query('period') period = 'm1', @Query('from') from?: string, @Query('to') to?: string) {
    if (!VALID_PERIODS.includes(period as VisitorPeriod)) {
      throw new BadRequestException('Période invalide.');
    }
    if (from === undefined && to === undefined) return this.analyticsService.getStats(period as VisitorPeriod);
    if (!isDayKey(from) || !isDayKey(to) || from! > to! || spanDays(from!, to!) > MAX_RANGE_DAYS) {
      throw new BadRequestException('Dates invalides.');
    }
    return this.analyticsService.getStats(period as VisitorPeriod, { from: from!, to: to! });
  }
}
