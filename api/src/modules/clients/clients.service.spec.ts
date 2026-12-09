import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ClientsService } from './clients.service';
import { Client } from '../../database/entities/client.entity';
import { Reservation } from '../../database/entities/reservation.entity';
import { RewardsService } from '../rewards/rewards.service';

describe('ClientsService', () => {
  let service: ClientsService;
  let clientRepo: { find: jest.Mock; findOne: jest.Mock; create: jest.Mock; save: jest.Mock; delete: jest.Mock };
  let reservationRepo: { findOne: jest.Mock; update: jest.Mock };
  let dataSource: { query: jest.Mock; transaction: jest.Mock };
  let rewardsService: { releasePurchasePoints: jest.Mock; awardIfCompleted: jest.Mock };
  let manager: { update: jest.Mock; getRepository: jest.Mock; query: jest.Mock };

  beforeEach(async () => {
    clientRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
      create: jest.fn((v) => v),
      save: jest.fn((v) => Promise.resolve({ id: 1, ...v })),
      delete: jest.fn(),
    };
    reservationRepo = { findOne: jest.fn(), update: jest.fn() };
    rewardsService = { releasePurchasePoints: jest.fn(), awardIfCompleted: jest.fn() };
    manager = { update: jest.fn().mockResolvedValue({ affected: 1 }), getRepository: jest.fn(() => clientRepo), query: jest.fn().mockResolvedValue([{ email: '' }]) };
    dataSource = { query: jest.fn(), transaction: jest.fn((fn) => fn(manager)) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ClientsService,
        { provide: getRepositoryToken(Client), useValue: clientRepo },
        { provide: getRepositoryToken(Reservation), useValue: reservationRepo },
        { provide: getDataSourceToken(), useValue: dataSource },
        { provide: RewardsService, useValue: rewardsService },
      ],
    }).compile();

    service = module.get(ClientsService);
  });

  it('findAll with no query returns every fiche, unfiltered', async () => {
    clientRepo.find.mockResolvedValue([{ id: 1, name: 'Alice', normalized_name: 'alice', phone: '0600000000' }]);
    dataSource.query.mockResolvedValue([{ client_id: 1, count: 3 }]);

    const result = await service.findAll();

    expect(result).toEqual([
      { id: 1, name: 'Alice', normalized_name: 'alice', phone: '0600000000', reservationCount: 3, hasFiche: true, hasAccount: false },
    ]);
  });

  it('findAll never leaks password_hash, even for a client with an account', async () => {
    clientRepo.find.mockResolvedValue([{ id: 1, name: 'Alice', normalized_name: 'alice', phone: '0600000000', password_hash: 'bcrypt-hash' }]);
    dataSource.query.mockResolvedValue([]);

    const result = await service.findAll();

    expect(result[0]).not.toHaveProperty('password_hash');
    expect(result[0]).toMatchObject({ hasAccount: true });
  });

  it('findAll matches a fiche by phone, not just name', async () => {
    clientRepo.find.mockResolvedValue([{ id: 1, name: 'Alice', normalized_name: 'alice', phone: '06 15 22 33 44' }]);
    dataSource.query.mockResolvedValue([]); // counts query, then history query

    const result = await service.findAll('0615');

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ hasFiche: true, name: 'Alice' });
  });

  it('findAll surfaces a past-reservation match by phone even without a fiche', async () => {
    clientRepo.find.mockResolvedValue([]); // no fiches at all
    dataSource.query.mockResolvedValue([
      { client_name: 'Client Sans Fiche', client_email: 'x@example.com', client_phone: '0615223344' },
    ]);

    const result = await service.findAll('0615');

    expect(result).toEqual([{ hasFiche: false, name: 'Client Sans Fiche', phone: '0615223344', email: 'x@example.com' }]);
  });

  it('findAll does not duplicate a person who already has a matching fiche', async () => {
    clientRepo.find.mockResolvedValue([{ id: 1, name: 'Alice', normalized_name: 'alice', phone: '0615223344' }]);
    dataSource.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM reservations')) {
        if (sql.includes('DISTINCT ON')) return [{ client_name: 'Alice', client_email: 'a@example.com', client_phone: '0615223344' }];
        return [{ client_id: 1, count: 2 }];
      }
      return [];
    });

    const result = await service.findAll('0615');

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ hasFiche: true, name: 'Alice' });
  });

  it('matchCandidates normalizes the name (case/whitespace-insensitive) before matching', async () => {
    clientRepo.find.mockResolvedValue([{ id: 1, name: 'Maxence Crespel', normalized_name: 'maxence crespel' }]);
    dataSource.query.mockResolvedValue([]);

    await service.matchCandidates('  MaXencE   cReSpEl ');

    expect(clientRepo.find).toHaveBeenCalledWith({ where: { normalized_name: 'maxence crespel' } });
  });

  it('matchCandidates returns an empty array for a blank name without querying', async () => {
    const result = await service.matchCandidates('   ');
    expect(result).toEqual([]);
    expect(clientRepo.find).not.toHaveBeenCalled();
  });

  it('matchCandidates attaches each candidate its own reservation history', async () => {
    clientRepo.find.mockResolvedValue([
      { id: 1, name: 'Maxence Crespel', normalized_name: 'maxence crespel' },
      { id: 2, name: 'Maxence Crespel', normalized_name: 'maxence crespel' },
    ]);
    dataSource.query.mockResolvedValue([
      { id: 10, client_id: 1, reservation_date: '2026-08-01', start_time: '10:00', status: 'completed', service_name: 'Coupe Femme' },
      { id: 11, client_id: 2, reservation_date: '2026-08-05', start_time: '11:00', status: 'confirmed', service_name: 'Coloration' },
    ]);

    const result = await service.matchCandidates('Maxence Crespel');

    expect(result).toHaveLength(2);
    expect(result[0].history).toEqual([
      { id: 10, client_id: 1, reservation_date: '2026-08-01', start_time: '10:00', status: 'completed', service_name: 'Coupe Femme' },
    ]);
    expect(result[1].history).toEqual([
      { id: 11, client_id: 2, reservation_date: '2026-08-05', start_time: '11:00', status: 'confirmed', service_name: 'Coloration' },
    ]);
  });

  it('suggestFromHistory returns an empty array without querying for a too-short query', async () => {
    const result = await service.suggestFromHistory('a');
    expect(result).toEqual([]);
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('suggestFromHistory wraps the query in a wildcard ILIKE and maps the columns', async () => {
    dataSource.query.mockResolvedValue([
      { client_name: 'Julie Martin', client_email: 'julie@example.com', client_phone: '0600000000' },
    ]);

    const result = await service.suggestFromHistory('juli');

    expect(dataSource.query).toHaveBeenCalledWith(expect.any(String), ['%juli%']);
    expect(result).toEqual([{ name: 'Julie Martin', email: 'julie@example.com', phone: '0600000000' }]);
  });

  it('create normalizes the name and trims text fields', async () => {
    const result = await service.create({ name: '  Maxence Crespel  ', phone: ' 0600000000 ', notes: ' allergie ' } as any);
    expect(result).toMatchObject({ name: 'Maxence Crespel', normalized_name: 'maxence crespel', phone: '0600000000', notes: 'allergie' });
  });

  it('createAndLink throws NotFoundException for a missing reservation', async () => {
    reservationRepo.findOne.mockResolvedValue(null);
    await expect(service.createAndLink({ reservationId: 999, name: 'Test' } as any)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('createAndLink creates the client and links the reservation in one transaction, then awards late points', async () => {
    reservationRepo.findOne.mockResolvedValue({ id: 5 });
    const client = await service.createAndLink({ reservationId: 5, name: 'Julie Martin' } as any);
    expect(manager.getRepository).toHaveBeenCalledWith(Client);
    expect(manager.update).toHaveBeenCalledWith(Reservation, { id: 5 }, { client_id: client.id });
    expect(rewardsService.releasePurchasePoints).toHaveBeenCalledWith(manager, 5, client.id);
    expect(rewardsService.awardIfCompleted).toHaveBeenCalledWith(5);
  });

  it('createAndLink creates no fiche when the link is refused', async () => {
    reservationRepo.findOne.mockResolvedValue({ id: 5 });
    rewardsService.releasePurchasePoints.mockRejectedValue(new BadRequestException('points déjà échangés'));
    await expect(service.createAndLink({ reservationId: 5, name: 'Julie Martin' } as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(rewardsService.awardIfCompleted).not.toHaveBeenCalled();
  });

  it('link throws NotFoundException for a missing client', async () => {
    clientRepo.findOne.mockResolvedValue(null);
    await expect(service.link(1, 999)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('link throws NotFoundException for a missing reservation', async () => {
    clientRepo.findOne.mockResolvedValue({ id: 1 });
    manager.update.mockResolvedValue({ affected: 0 });
    await expect(service.link(999, 1)).rejects.toBeInstanceOf(NotFoundException);
    expect(rewardsService.releasePurchasePoints).not.toHaveBeenCalled();
    expect(rewardsService.awardIfCompleted).not.toHaveBeenCalled();
  });

  it('link sets client_id, moves the points in the same transaction, then awards late points', async () => {
    clientRepo.findOne.mockResolvedValue({ id: 1 });
    await service.link(5, 1);
    expect(manager.update).toHaveBeenCalledWith(Reservation, { id: 5 }, { client_id: 1 });
    expect(rewardsService.releasePurchasePoints).toHaveBeenCalledWith(manager, 5, 1);
    expect(rewardsService.awardIfCompleted).toHaveBeenCalledWith(5);
  });

  it('link is refused (nothing awarded) when the current fiche already spent the points', async () => {
    clientRepo.findOne.mockResolvedValue({ id: 1 });
    rewardsService.releasePurchasePoints.mockRejectedValue(new BadRequestException('points déjà échangés'));
    await expect(service.link(5, 2)).rejects.toBeInstanceOf(BadRequestException);
    expect(rewardsService.awardIfCompleted).not.toHaveBeenCalled();
  });

  it('unlink clears client_id and releases the points in the same transaction', async () => {
    await service.unlink(5);
    expect(manager.update).toHaveBeenCalledWith(Reservation, { id: 5 }, { client_id: null });
    expect(rewardsService.releasePurchasePoints).toHaveBeenCalledWith(manager, 5, null);
    expect(rewardsService.awardIfCompleted).not.toHaveBeenCalled();
  });

  it('findOne returns the loyalty balance (earnings minus redemptions) and the reward tiers', async () => {
    clientRepo.findOne.mockResolvedValue({ id: 1, name: 'Alice', password_hash: 'bcrypt-hash' });
    dataSource.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM loyalty_points')) {
        return [
          { points: -50, reason: 'redeem', created_at: new Date('2026-10-02') },
          { points: 60, reason: 'purchase', created_at: new Date('2026-09-01') },
          { points: 20, reason: 'referral_sponsor', created_at: new Date('2026-08-01') },
        ];
      }
      return [];
    });

    const result = await service.findOne(1);

    expect(result.loyalty.points).toBe(30);
    expect(result.loyalty.movements).toHaveLength(3);
    expect(result.loyalty.tiers[0]).toEqual({ points: 50, amountCents: 500 });
    expect(result).not.toHaveProperty('password_hash');
  });

  it('unlink throws NotFoundException for a missing reservation', async () => {
    manager.update.mockResolvedValue({ affected: 0 });
    await expect(service.unlink(999)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('update re-normalizes the name when it changes', async () => {
    clientRepo.findOne.mockResolvedValue({ id: 1, name: 'Old Name', normalized_name: 'old name', phone: '', email: '', notes: '' });
    await service.update(1, { name: 'New Name' } as any);
    expect(clientRepo.save).toHaveBeenCalledWith(expect.objectContaining({ name: 'New Name', normalized_name: 'new name' }));
  });

  it('update throws NotFoundException for a missing client', async () => {
    clientRepo.findOne.mockResolvedValue(null);
    await expect(service.update(999, { notes: 'x' } as any)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('remove throws NotFoundException for an unknown fiche', async () => {
    clientRepo.findOne.mockResolvedValue(null);
    await expect(service.remove(999)).rejects.toBeInstanceOf(NotFoundException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('remove fully erases the fiche (reservations anonymized) in one transaction', async () => {
    clientRepo.findOne.mockResolvedValue({ id: 1 });
    await expect(service.remove(1)).resolves.toBeUndefined();
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
  });
});
