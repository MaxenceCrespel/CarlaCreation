import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException } from '@nestjs/common';
import { RewardsService } from './rewards.service';
import { Client } from '../../database/entities/client.entity';
import { SettingsService } from '../settings/settings.service';
import { PromotionsService } from '../promotions/promotions.service';
import { MailService } from '../mail/mail.service';

describe('RewardsService', () => {
  let service: RewardsService;
  let clientRepo: { findOne: jest.Mock; update: jest.Mock };
  let dataSource: { query: jest.Mock; transaction: jest.Mock };
  let settingsService: { getBirthdayDiscountPercent: jest.Mock };
  let promotionsService: { createAutoCode: jest.Mock };
  let mailService: { sendRedeemedReward: jest.Mock; sendBirthdayReward: jest.Mock };

  beforeEach(async () => {
    clientRepo = { findOne: jest.fn(), update: jest.fn() };
    dataSource = { query: jest.fn(), transaction: jest.fn() };
    settingsService = { getBirthdayDiscountPercent: jest.fn().mockResolvedValue(10) };
    promotionsService = { createAutoCode: jest.fn().mockResolvedValue({ code: 'ABCD1234' }) };
    mailService = { sendRedeemedReward: jest.fn(), sendBirthdayReward: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RewardsService,
        { provide: getRepositoryToken(Client), useValue: clientRepo },
        { provide: getDataSourceToken(), useValue: dataSource },
        { provide: SettingsService, useValue: settingsService },
        { provide: PromotionsService, useValue: promotionsService },
        { provide: MailService, useValue: mailService },
      ],
    }).compile();

    service = module.get(RewardsService);
  });

  describe('onReservationsCompleted', () => {
    function mockRows(rows: unknown[]) {
      dataSource.query.mockImplementation(async (sql: string) => (sql.includes('FROM reservations r') ? rows : []));
    }
    const pointsInserts = () => dataSource.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO loyalty_points'));

    it('earns 1 point per full 4 € of net prestation, idempotently keyed by reservation', async () => {
      mockRows([{ id: 7, client_id: 1, price_cents: 4500, addons_cents: '1000', discount_percent: 0, discount_cents: 0 }]); // 55 € -> 13
      clientRepo.findOne.mockResolvedValue({ id: 1, referred_by_client_id: null });

      await service.onReservationsCompleted([7]);

      expect(pointsInserts()).toHaveLength(1);
      expect(pointsInserts()[0][1]).toEqual([1, 13, 'purchase', 'purchase:7']);
    });

    it('computes points after the percent and euro discounts', async () => {
      mockRows([{ id: 8, client_id: 1, price_cents: 5000, addons_cents: '0', discount_percent: 10, discount_cents: 500 }]); // 45-5 = 40 € -> 10
      clientRepo.findOne.mockResolvedValue({ id: 1, referred_by_client_id: null });

      await service.onReservationsCompleted([8]);

      expect(pointsInserts()[0][1]).toEqual([1, 10, 'purchase', 'purchase:8']);
    });

    it('awards nothing below 4 €', async () => {
      mockRows([{ id: 9, client_id: 1, price_cents: 300, addons_cents: '0', discount_percent: 0, discount_cents: 0 }]);
      clientRepo.findOne.mockResolvedValue({ id: 1, referred_by_client_id: null });

      await service.onReservationsCompleted([9]);

      expect(pointsInserts()).toHaveLength(0);
    });

    it('validates a referral on the referee first completed reservation: 20 to the sponsor, 10 to the referee', async () => {
      mockRows([{ id: 7, client_id: 2, price_cents: 100, addons_cents: '0', discount_percent: 0, discount_cents: 0 }]);
      clientRepo.findOne.mockImplementation(async ({ where }: { where: { id: number } }) =>
        where.id === 2 ? { id: 2, referred_by_client_id: 1, referral_rewarded_at: null } : { id: 1 },
      );

      await service.onReservationsCompleted([7]);

      expect(pointsInserts().map((c) => c[1])).toEqual([
        [1, 20, 'referral_sponsor', 'referral:sponsor:2'],
        [2, 10, 'referral_referee', 'referral:referee:2'],
      ]);
      expect(clientRepo.update).toHaveBeenCalledWith({ id: 2 }, { referral_rewarded_at: expect.any(Date) });
    });

    it('does not reward a referral twice', async () => {
      mockRows([{ id: 7, client_id: 2, price_cents: 100, addons_cents: '0', discount_percent: 0, discount_cents: 0 }]);
      clientRepo.findOne.mockResolvedValue({ id: 2, referred_by_client_id: 1, referral_rewarded_at: new Date() });

      await service.onReservationsCompleted([7]);

      expect(pointsInserts()).toHaveLength(0);
    });

    it('swallows errors (must never block a status change)', async () => {
      dataSource.query.mockRejectedValue(new Error('DB is down'));
      await expect(service.onReservationsCompleted([1])).resolves.toBeUndefined();
    });
  });

  describe('releasePurchasePoints (lien / déliaison, dans la transaction)', () => {
    // Ligne purchase:7 de 10 pts appartenant à la fiche 1, dont le solde total vaut `balance`.
    function managerWith(row: { client_id: number; points: number } | null, balance = 30) {
      const query = jest.fn(async (sql: string, _params?: unknown[]) => {
        if (sql.includes('SELECT client_id, points FROM loyalty_points')) return row ? [row] : [];
        if (sql.includes('SUM(points)')) return [{ total: String(balance) }];
        return [];
      });
      const sqls = () => query.mock.calls.map(([sql, params]) => [String(sql).replace(/\s+/g, ' ').trim(), params]);
      return { manager: { query } as any, sqls };
    }

    it('moves the points to the new fiche on a re-link A -> B, without inserting anything', async () => {
      const { manager, sqls } = managerWith({ client_id: 1, points: 10 });
      await service.releasePurchasePoints(manager, 7, 2);
      expect(sqls()).toContainEqual(['UPDATE loyalty_points SET client_id = $1 WHERE dedupe_key = $2', [2, 'purchase:7']]);
      expect(sqls().some(([sql]) => /^(INSERT|DELETE)/.test(sql as string))).toBe(false);
    });

    it('removes the points on unlink', async () => {
      const { manager, sqls } = managerWith({ client_id: 1, points: 10 });
      await service.releasePurchasePoints(manager, 7, null);
      expect(sqls()).toContainEqual(['DELETE FROM loyalty_points WHERE dedupe_key = $1', ['purchase:7']]);
    });

    it('locks the current fiche (like redeem) before reading its balance', async () => {
      const { manager, sqls } = managerWith({ client_id: 1, points: 10 });
      await service.releasePurchasePoints(manager, 7, null);
      const order = sqls().map(([sql]) => sql as string);
      const lock = order.findIndex((sql) => sql === 'SELECT id FROM clients WHERE id = $1 FOR UPDATE');
      expect(lock).toBeGreaterThan(-1);
      expect(lock).toBeLessThan(order.findIndex((sql) => sql.includes('SUM(points)')));
    });

    it.each([
      ['re-link', 2],
      ['unlink', null],
    ])('refuses a %s once the points were already spent (no negative balance)', async (_label, target) => {
      const { manager, sqls } = managerWith({ client_id: 1, points: 10 }, 5); // 10 gagnés, 5 restants
      await expect(service.releasePurchasePoints(manager, 7, target)).rejects.toBeInstanceOf(BadRequestException);
      expect(sqls().some(([sql]) => /^(UPDATE|DELETE)/.test(sql as string))).toBe(false);
    });

    it('allows it when the balance stays at exactly zero', async () => {
      const { manager } = managerWith({ client_id: 1, points: 10 }, 10);
      await expect(service.releasePurchasePoints(manager, 7, null)).resolves.toBeUndefined();
    });

    it('does nothing when the reservation earned no points, or stays on the same fiche', async () => {
      for (const [row, target] of [[null, 2], [{ client_id: 2, points: 10 }, 2]] as const) {
        const { manager, sqls } = managerWith(row);
        await service.releasePurchasePoints(manager, 7, target);
        expect(sqls()).toHaveLength(1);
      }
    });
  });

  describe('awardIfCompleted (après un lien)', () => {
    function mockReservation(row: unknown, rows: unknown[] = []) {
      dataSource.query.mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT status, client_id')) return row ? [row] : [];
        if (sql.includes('FROM reservations r')) return rows;
        return [];
      });
    }
    const inserts = () => dataSource.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO loyalty_points'));

    it('earns the points of a reservation linked after it was completed', async () => {
      mockReservation({ status: 'completed', client_id: 3 }, [{ id: 7, client_id: 3, price_cents: 4000, addons_cents: '0', discount_percent: 0, discount_cents: 0 }]);
      clientRepo.findOne.mockResolvedValue({ id: 3, referred_by_client_id: null });

      await service.awardIfCompleted(7);

      expect(inserts()).toHaveLength(1);
      expect(inserts()[0][1]).toEqual([3, 10, 'purchase', 'purchase:7']);
    });

    it('inserts nothing for a completed reservation worth under 4 €', async () => {
      mockReservation({ status: 'completed', client_id: 3 }, [{ id: 7, client_id: 3, price_cents: 300, addons_cents: '0', discount_percent: 0, discount_cents: 0 }]);
      clientRepo.findOne.mockResolvedValue({ id: 3, referred_by_client_id: null });

      await service.awardIfCompleted(7);

      expect(inserts()).toHaveLength(0);
    });

    it('does nothing for a reservation that is not completed yet', async () => {
      mockReservation({ status: 'confirmed', client_id: 3 });
      await service.awardIfCompleted(7);
      expect(dataSource.query).toHaveBeenCalledTimes(1);
    });

    it('swallows errors (the link itself is already saved)', async () => {
      dataSource.query.mockRejectedValue(new Error('db down'));
      await expect(service.awardIfCompleted(7)).resolves.toBeUndefined();
    });
  });

  describe('redeem', () => {
    function mockTransaction(balance: number) {
      const manager = {
        query: jest.fn(async (sql: string) => (sql.includes('SUM(points)') ? [{ total: String(balance) }] : [])),
      };
      dataSource.transaction.mockImplementation(async (fn: (m: unknown) => unknown) => fn(manager));
      return manager;
    }

    it('rejects an unknown tier', async () => {
      await expect(service.redeem(1, 60)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects when the balance is too low, without debiting', async () => {
      clientRepo.findOne.mockResolvedValue({ id: 1, name: 'Jeanne', email: 'j@e.com' });
      const manager = mockTransaction(40);

      await expect(service.redeem(1, 50)).rejects.toBeInstanceOf(BadRequestException);
      expect(manager.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO loyalty_points'))).toBe(false);
    });

    it('debits the points and issues a single-use euro code, then emails it', async () => {
      clientRepo.findOne.mockResolvedValue({ id: 1, name: 'Jeanne', email: 'j@e.com' });
      const manager = mockTransaction(120);

      const result = await service.redeem(1, 100);

      expect(manager.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO loyalty_points'), [1, -100]);
      expect(promotionsService.createAutoCode).toHaveBeenCalledWith(expect.stringContaining('Jeanne'), 0, 1, { amountCents: 1200, manager });
      expect(mailService.sendRedeemedReward).toHaveBeenCalledWith({ clientName: 'Jeanne', clientEmail: 'j@e.com', code: 'ABCD1234', amountCents: 1200 });
      expect(result).toEqual({ code: 'ABCD1234', amountCents: 1200 });
    });
  });

  describe('dispatchBirthdayRewards', () => {
    it('issues a 10% code valid one month and marks the year', async () => {
      dataSource.query.mockResolvedValue([{ id: 1, name: 'Paul Martin', email: 'paul@example.com' }]);

      await service.dispatchBirthdayRewards();

      const opts = promotionsService.createAutoCode.mock.calls[0][3];
      expect(promotionsService.createAutoCode).toHaveBeenCalledWith(expect.stringContaining('Paul Martin'), 10, 1, { expiresAt: expect.any(Date) });
      expect(opts.expiresAt.getTime()).toBeGreaterThan(Date.now() + 27 * 86_400_000);
      expect(mailService.sendBirthdayReward).toHaveBeenCalledWith(expect.objectContaining({ code: 'ABCD1234', discountPercent: 10, validUntil: expect.any(Date) }));
      expect(clientRepo.update).toHaveBeenCalledWith({ id: 1 }, { birthday_reward_year: expect.any(Number) });
    });

    it('does nothing when no client matches today', async () => {
      dataSource.query.mockResolvedValue([]);
      await service.dispatchBirthdayRewards();
      expect(promotionsService.createAutoCode).not.toHaveBeenCalled();
    });

    it('keeps going for remaining clients if one reward fails', async () => {
      dataSource.query.mockResolvedValue([
        { id: 1, name: 'Fails', email: 'fails@example.com' },
        { id: 2, name: 'Works', email: 'works@example.com' },
      ]);
      promotionsService.createAutoCode.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ code: 'WXYZ9876' });

      await service.dispatchBirthdayRewards();

      expect(mailService.sendBirthdayReward).toHaveBeenCalledTimes(1);
    });
  });
});
