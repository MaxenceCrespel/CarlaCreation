import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ReservationsService } from './reservations.service';
import { Reservation } from '../../database/entities/reservation.entity';
import { Service } from '../../database/entities/service.entity';
import { ServiceAddon } from '../../database/entities/service-addon.entity';
import { DailyHours } from '../../database/entities/daily-hours.entity';
import { DailyHoursRange } from '../../database/entities/daily-hours-range.entity';
import { MailService } from '../mail/mail.service';
import { SettingsService } from '../settings/settings.service';
import { DistanceService } from '../distance/distance.service';
import { PushService } from '../push/push.service';
import { PromotionsService } from '../promotions/promotions.service';
import { StripeService } from '../stripe/stripe.service';
import { PaymentsService } from '../stripe/payments.service';
import { RewardsService } from '../rewards/rewards.service';

describe('ReservationsService', () => {
  let service: ReservationsService;
  let dataSource: { transaction: jest.Mock; query: jest.Mock };
  let reservationRepo: { createQueryBuilder: jest.Mock; findOne: jest.Mock; update: jest.Mock; delete: jest.Mock };
  let serviceRepo: { findOne: jest.Mock };
  let addonRepo: { find: jest.Mock };
  let mailService: {
    sendBookingReceived: jest.Mock;
    sendStatusUpdate: jest.Mock;
    sendAdminNewBookingNotification: jest.Mock;
    sendAdminCancellationNotification: jest.Mock;
    sendReminder: jest.Mock;
  };
  let settingsService: {
    getTravelBufferMinutes: jest.Mock;
    getTravelFeeFallbackCents: jest.Mock;
    getTravelFeeTiers: jest.Mock;
  };
  let distanceService: { estimate: jest.Mock };
  let pushService: { notifyAdmins: jest.Mock };
  let promotionsService: { findSelectable: jest.Mock; findByCode: jest.Mock; findAll: jest.Mock; releaseCodes: jest.Mock; reclaimCodes: jest.Mock };
  let stripeService: { isEnabled: jest.Mock; createCheckoutSession: jest.Mock };
  let paymentsService: {
    findByGroupId: jest.Mock;
    createPending: jest.Mock;
    refund: jest.Mock;
    capture: jest.Mock;
    cancelAuthorization: jest.Mock;
    markAbandoned: jest.Mock;
    syncPending: jest.Mock;
  };
  let rewardsService: { onReservationsCompleted: jest.Mock };

  const HAIRCUT = { id: 1, name: 'Coupe Femme', duration_minutes: 45, active: true };
  const MANICURE = { id: 7, name: 'Manucure Classique', duration_minutes: 30, active: true };

  beforeEach(async () => {
    dataSource = {
      transaction: jest.fn(async (fn) => {
        let nextId = 100;
        const manager = {
          insert: jest.fn(async () => ({ identifiers: [{ id: nextId++ }] })),
          update: jest.fn(),
          delete: jest.fn(),
          query: jest.fn(),
        };
        return fn(manager);
      }),
      query: jest.fn(),
    };
    reservationRepo = {
      createQueryBuilder: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    };
    serviceRepo = { findOne: jest.fn() };
    addonRepo = { find: jest.fn().mockResolvedValue([]) };
    mailService = {
      sendBookingReceived: jest.fn(),
      sendStatusUpdate: jest.fn(),
      sendAdminNewBookingNotification: jest.fn(),
      sendAdminCancellationNotification: jest.fn(),
      sendReminder: jest.fn(),
    };
    // 30 minutes, matching the app_settings default — kept in sync with the
    // "travelBufferMinutes is 30" assumption in the tests below.
    settingsService = {
      getTravelBufferMinutes: jest.fn().mockResolvedValue(30),
      getTravelFeeFallbackCents: jest.fn().mockResolvedValue(200),
      getTravelFeeTiers: jest.fn().mockResolvedValue([
        { minKm: 0, feeCents: 0 },
        { minKm: 10, feeCents: 200 },
      ]),
    };
    // No address geocoded by default — most tests don't care about travel
    // distance, so this keeps them on the "flat fallback fee only" path.
    distanceService = { estimate: jest.fn().mockResolvedValue(null) };
    pushService = { notifyAdmins: jest.fn() };
    // No promotion applied by default — tests that care about discounts
    // set up their own findSelectable/findByCode/findAll return values.
    promotionsService = {
      findSelectable: jest.fn().mockResolvedValue([]),
      findByCode: jest.fn().mockRejectedValue(new NotFoundException('Code promo invalide ou expiré.')),
      findAll: jest.fn().mockResolvedValue([]),
      releaseCodes: jest.fn(),
      reclaimCodes: jest.fn(),
    };
    // Stripe disabled by default, same as a deployment with no keys set —
    // tests that care about the payment path enable it explicitly.
    stripeService = {
      isEnabled: jest.fn().mockReturnValue(false),
      createCheckoutSession: jest.fn(),
    };
    paymentsService = {
      findByGroupId: jest.fn().mockResolvedValue(null),
      createPending: jest.fn(),
      refund: jest.fn(),
      capture: jest.fn(),
      cancelAuthorization: jest.fn(),
      markAbandoned: jest.fn(),
      syncPending: jest.fn(),
    };
    rewardsService = { onReservationsCompleted: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReservationsService,
        { provide: getDataSourceToken(), useValue: dataSource },
        { provide: getRepositoryToken(Reservation), useValue: reservationRepo },
        { provide: getRepositoryToken(Service), useValue: serviceRepo },
        { provide: getRepositoryToken(ServiceAddon), useValue: addonRepo },
        { provide: MailService, useValue: mailService },
        { provide: SettingsService, useValue: settingsService },
        { provide: DistanceService, useValue: distanceService },
        { provide: PushService, useValue: pushService },
        { provide: PromotionsService, useValue: promotionsService },
        { provide: StripeService, useValue: stripeService },
        { provide: PaymentsService, useValue: paymentsService },
        { provide: RewardsService, useValue: rewardsService },
      ],
    }).compile();

    service = module.get(ReservationsService);
  });

  function noOverlap() {
    reservationRepo.createQueryBuilder.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    });
  }

  it('createManual rejects an unknown service', async () => {
    serviceRepo.findOne.mockResolvedValue(null);

    await expect(
      service.createManual({
        serviceId: 999,
        clientName: 'Test',
        clientEmail: 'test@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '10:00',
      } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('createManual detects a time overlap with an existing reservation', async () => {
    serviceRepo.findOne.mockResolvedValue(HAIRCUT);
    reservationRepo.createQueryBuilder.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([{ start_time: '10:15', end_time: '11:00' }]),
    });

    await expect(
      service.createManual({
        serviceId: 1,
        clientName: 'Test',
        clientEmail: 'test@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '10:00',
        status: 'confirmed',
      } as any),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('createManual reports the colliding bookings in a 409 OVERLAP the admin can confirm', async () => {
    serviceRepo.findOne.mockResolvedValue(HAIRCUT);
    reservationRepo.createQueryBuilder.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        { id: 9, client_name: 'Alice', status: 'confirmed', start_time: '10:15', end_time: '11:00', at_client_home: false, travel_duration_minutes: null },
      ]),
    });
    dataSource.transaction.mockImplementationOnce(async (fn) => fn({ query: jest.fn(), insert: jest.fn() }));

    const err = await service
      .createManual({
        serviceId: 1,
        clientName: 'Bob',
        clientEmail: 'b@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '10:30',
        status: 'confirmed',
      } as any)
      .catch((e) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'OVERLAP',
      overlaps: [{ id: 9, clientName: 'Alice', startTime: '10:15', endTime: '11:00' }],
    });
  });

  it('createManual allows a genuinely overlapping slot when allowOverlap is set', async () => {
    serviceRepo.findOne.mockResolvedValue(HAIRCUT);
    // No createQueryBuilder call expected at all — allowOverlap skips the
    // overlap check (and thus the "existing" lookup) entirely.
    reservationRepo.createQueryBuilder.mockImplementation(() => {
      throw new Error('should not query for overlaps when allowOverlap is true');
    });
    dataSource.transaction.mockImplementationOnce(async (fn) => {
      const manager = { query: jest.fn(), insert: jest.fn(async () => ({ identifiers: [{ id: 300 }] })) };
      return fn(manager);
    });

    await expect(
      service.createManual({
        serviceId: 1,
        clientName: 'Coupe pendant la pose',
        clientEmail: 'test@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '10:30',
        status: 'confirmed',
        allowOverlap: true,
      } as any),
    ).resolves.toMatchObject({ startTime: '10:30' });
  });

  it('createManual rejects a slot that only overlaps the travel buffer of an existing home visit', async () => {
    // travelBufferMinutes is 30 — an existing 10:15–11:00 à-domicile visit
    // busies 09:45–11:30, so a studio booking starting at 11:00 collides.
    serviceRepo.findOne.mockResolvedValue(HAIRCUT);
    reservationRepo.createQueryBuilder.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([{ start_time: '10:15', end_time: '11:00', at_client_home: true }]),
    });

    await expect(
      service.createManual({
        serviceId: 1,
        clientName: 'Test',
        clientEmail: 'test@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '11:00',
        status: 'confirmed',
      } as any),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("createManual sizes the new booking's own travel buffer from its real distance, not the flat default", async () => {
    // Existing 09:00–09:30 à-domicile visit has no persisted travel
    // duration, so it falls back to the flat 30-min default: busy
    // 08:30–10:00. The NEW à-domicile booking at 10:05 (15 min, ends
    // 10:20) only avoids that if ITS OWN buffer is its real 5-minute
    // travel time (candidate 10:00–10:25) rather than the flat 30 min
    // (which would expand it to 09:35–10:50 and collide).
    serviceRepo.findOne.mockResolvedValue(HAIRCUT);
    distanceService.estimate.mockResolvedValue({ distanceKm: 2, durationMinutes: 5 });
    reservationRepo.createQueryBuilder.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([{ start_time: '09:00', end_time: '09:30', at_client_home: true, travel_duration_minutes: null }]),
    });
    dataSource.transaction.mockImplementationOnce(async (fn) => {
      const manager = { query: jest.fn(), insert: jest.fn(async () => ({ identifiers: [{ id: 400 }] })) };
      return fn(manager);
    });

    await expect(
      service.createManual({
        serviceId: 1,
        clientName: 'Test',
        clientEmail: 'test@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '10:05',
        status: 'confirmed',
        atClientHome: true,
        clientAddress: 'Nearby address',
      } as any),
    ).resolves.toMatchObject({ startTime: '10:05' });
  });

  it('createManual stores atClientHome and clientAddress on every guest row', async () => {
    serviceRepo.findOne.mockResolvedValue(HAIRCUT);
    noOverlap();

    const insertCalls: Record<string, unknown>[] = [];
    dataSource.transaction.mockImplementationOnce(async (fn) => {
      const manager = {
          query: jest.fn(),
        insert: jest.fn(async (_entity: unknown, payload: Record<string, unknown>) => {
          insertCalls.push(payload);
          return { identifiers: [{ id: 100 + insertCalls.length }] };
        }),
      };
      return fn(manager);
    });

    await service.createManual({
      serviceId: 1,
      clientName: 'Test',
      clientEmail: 'test@example.com',
      clientPhone: '0600000000',
      date: '2099-01-01',
      startTime: '10:00',
      status: 'confirmed',
      atClientHome: true,
      clientAddress: '12 rue du Test, 59000 Lille',
    } as any);

    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0]).toMatchObject({ at_client_home: true, client_address: '12 rue du Test, 59000 Lille' });
  });

  it('createManual persists only the flat base fee when the address cannot be geocoded', async () => {
    serviceRepo.findOne.mockResolvedValue(HAIRCUT);
    noOverlap();
    distanceService.estimate.mockResolvedValue(null);

    const insertCalls: Record<string, unknown>[] = [];
    dataSource.transaction.mockImplementationOnce(async (fn) => {
      const manager = { query: jest.fn(), insert: jest.fn(async (_entity: unknown, payload: Record<string, unknown>) => (insertCalls.push(payload), { identifiers: [{ id: 200 }] })) };
      return fn(manager);
    });

    await service.createManual({
      serviceId: 1,
      clientName: 'Test',
      clientEmail: 'test@example.com',
      clientPhone: '0600000000',
      date: '2099-01-01',
      startTime: '10:00',
      status: 'confirmed',
      atClientHome: true,
      clientAddress: 'Somewhere unresolvable',
    } as any);

    expect(insertCalls[0]).toMatchObject({ travel_fee_cents: 200, travel_distance_km: null, travel_duration_minutes: null });
  });

  it('createManual is free within the configured radius when the address geocodes successfully', async () => {
    serviceRepo.findOne.mockResolvedValue(HAIRCUT);
    noOverlap();
    distanceService.estimate.mockResolvedValue({ distanceKm: 8.4, durationMinutes: 15 });

    const insertCalls: Record<string, unknown>[] = [];
    dataSource.transaction.mockImplementationOnce(async (fn) => {
      const manager = { query: jest.fn(), insert: jest.fn(async (_entity: unknown, payload: Record<string, unknown>) => (insertCalls.push(payload), { identifiers: [{ id: 201 }] })) };
      return fn(manager);
    });

    await service.createManual({
      serviceId: 1,
      clientName: 'Test',
      clientEmail: 'test@example.com',
      clientPhone: '0600000000',
      date: '2099-01-01',
      startTime: '10:00',
      status: 'confirmed',
      atClientHome: true,
      clientAddress: '12 rue du Test, 59000 Lille',
    } as any);

    // 8.4km is under the 10km free-radius tier, so no fee — even though the
    // distance is now known and persisted.
    expect(insertCalls[0]).toMatchObject({ travel_fee_cents: 0, travel_distance_km: 8.4, travel_duration_minutes: 15 });
  });

  it('createManual applies the matching tier fee once past the free radius', async () => {
    serviceRepo.findOne.mockResolvedValue(HAIRCUT);
    noOverlap();
    distanceService.estimate.mockResolvedValue({ distanceKm: 15, durationMinutes: 30 });

    const insertCalls: Record<string, unknown>[] = [];
    dataSource.transaction.mockImplementationOnce(async (fn) => {
      const manager = { query: jest.fn(), insert: jest.fn(async (_entity: unknown, payload: Record<string, unknown>) => (insertCalls.push(payload), { identifiers: [{ id: 203 }] })) };
      return fn(manager);
    });

    await service.createManual({
      serviceId: 1,
      clientName: 'Test',
      clientEmail: 'test@example.com',
      clientPhone: '0600000000',
      date: '2099-01-01',
      startTime: '10:00',
      status: 'confirmed',
      atClientHome: true,
      clientAddress: 'Somewhere further away',
    } as any);

    expect(insertCalls[0]).toMatchObject({ travel_fee_cents: 200, travel_distance_km: 15, travel_duration_minutes: 30 });
  });

  it('createManual leaves travel fields null for a studio (non à-domicile) booking', async () => {
    serviceRepo.findOne.mockResolvedValue(HAIRCUT);
    noOverlap();

    const insertCalls: Record<string, unknown>[] = [];
    dataSource.transaction.mockImplementationOnce(async (fn) => {
      const manager = { query: jest.fn(), insert: jest.fn(async (_entity: unknown, payload: Record<string, unknown>) => (insertCalls.push(payload), { identifiers: [{ id: 202 }] })) };
      return fn(manager);
    });

    await service.createManual({
      serviceId: 1,
      clientName: 'Test',
      clientEmail: 'test@example.com',
      clientPhone: '0600000000',
      date: '2099-01-01',
      startTime: '10:00',
      status: 'confirmed',
    } as any);

    expect(distanceService.estimate).not.toHaveBeenCalled();
    expect(insertCalls[0]).toMatchObject({ travel_fee_cents: null, travel_distance_km: null, travel_duration_minutes: null });
  });

  describe('estimateTravel', () => {
    it('reports unavailable and the flat fallback fee when geocoding fails', async () => {
      distanceService.estimate.mockResolvedValue(null);
      await expect(service.estimateTravel('Somewhere unresolvable')).resolves.toEqual({
        available: false,
        feeCents: 200,
        distanceKm: null,
        durationMinutes: null,
      });
    });

    it('reports the matching tier fee when geocoding succeeds', async () => {
      distanceService.estimate.mockResolvedValue({ distanceKm: 10, durationMinutes: 30 });
      await expect(service.estimateTravel('12 rue du Test, 59000 Lille')).resolves.toEqual({
        available: true,
        feeCents: 200,
        distanceKm: 10,
        durationMinutes: 30,
      });
    });
  });

  describe('addons', () => {
    const NAIL_ART = { id: 50, service_id: 7, name: 'Nail Art', extra_price_cents: 1000, extra_duration_minutes: 15, active: true };

    it('extends the reservation duration and records a reservation_addons row for a valid addon', async () => {
      serviceRepo.findOne.mockResolvedValue(MANICURE);
      addonRepo.find.mockResolvedValue([NAIL_ART]);
      noOverlap();

      const inserts: { entity: unknown; payload: unknown }[] = [];
      dataSource.transaction.mockImplementationOnce(async (fn) => {
        const manager = {
          query: jest.fn(),
          insert: jest.fn(async (entity: unknown, payload: unknown) => {
            inserts.push({ entity, payload });
            return { identifiers: [{ id: 200 }] };
          }),
        };
        return fn(manager);
      });

      const result = await service.createManual({
        serviceId: 7,
        clientName: 'Test',
        clientEmail: 'test@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '10:00',
        status: 'confirmed',
        addonIds: [50],
      } as any);

      // 30 min (Manucure Classique) + 15 min (Nail Art) = 45 min
      expect(result.guests[0]).toMatchObject({ startTime: '10:00', endTime: '10:45' });
      expect(result.guests[0].serviceName).toBe('Manucure Classique + Nail Art');

      const addonInsert = inserts.find((i) => Array.isArray(i.payload));
      expect(addonInsert).toBeTruthy();
      expect((addonInsert!.payload as any[])[0]).toMatchObject({
        reservation_id: 200,
        name: 'Nail Art',
        extra_price_cents: 1000,
        extra_duration_minutes: 15,
      });
    });

    it('extends the duration correctly with TWO addons selected at once', async () => {
      const POLISH = { id: 51, service_id: 7, name: 'Pose Vernis', extra_price_cents: 500, extra_duration_minutes: 10, active: true };
      serviceRepo.findOne.mockResolvedValue(MANICURE);
      addonRepo.find.mockResolvedValue([NAIL_ART, POLISH]);
      noOverlap();

      dataSource.transaction.mockImplementationOnce(async (fn) => {
        const manager = { query: jest.fn(), insert: jest.fn(async () => ({ identifiers: [{ id: 201 }] })) };
        return fn(manager);
      });

      const result = await service.createManual({
        serviceId: 7,
        clientName: 'Test',
        clientEmail: 'test@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '10:00',
        status: 'confirmed',
        addonIds: [50, 51],
      } as any);

      // 30 min (Manucure Classique) + 15 min (Nail Art) + 10 min (Pose Vernis) = 55 min
      expect(result.guests[0]).toMatchObject({ startTime: '10:00', endTime: '10:55' });
    });

    it('findAllForAdmin attaches each reservation\'s addons alongside its service name', async () => {
      dataSource.query.mockImplementation((sql: string) => {
        if (sql.includes('JOIN services s')) {
          return Promise.resolve([
            { id: 1, service_name: 'Manucure Classique', addons: undefined },
            { id: 2, service_name: 'Coupe Femme', addons: undefined },
          ]);
        }
        if (sql.includes('FROM reservation_addons')) {
          return Promise.resolve([{ reservation_id: 1, name: 'Nail Art', extra_price_cents: 1000, extra_duration_minutes: 15 }]);
        }
        throw new Error(`Unexpected query: ${sql}`);
      });

      const rows = await service.findAllForAdmin();

      expect(rows.find((r) => r.id === 1)?.addons).toEqual([{ name: 'Nail Art', extra_price_cents: 1000, extra_duration_minutes: 15 }]);
      expect(rows.find((r) => r.id === 2)?.addons).toEqual([]);
    });

    it('findAllForAdmin attaches online payment status by group_id, batched in one query', async () => {
      dataSource.query.mockImplementation((sql: string) => {
        if (sql.includes('JOIN services s')) {
          return Promise.resolve([
            { id: 1, group_id: 'group-a', service_name: 'Manucure Classique' },
            { id: 2, group_id: 'group-b', service_name: 'Coupe Femme' },
            { id: 3, group_id: null, service_name: 'Coupe Femme' }, // pre-payments-feature booking
          ]);
        }
        if (sql.includes('FROM reservation_addons')) return Promise.resolve([]);
        if (sql.includes('FROM payments')) {
          return Promise.resolve([{ group_id: 'group-a', status: 'paid', amount_cents: 4500 }]);
        }
        throw new Error(`Unexpected query: ${sql}`);
      });

      const rows = await service.findAllForAdmin();

      expect(rows.find((r) => r.id === 1)).toMatchObject({ payment_status: 'paid', payment_amount_cents: 4500 });
      expect(rows.find((r) => r.id === 2)).toMatchObject({ payment_status: null, payment_amount_cents: null });
      expect(rows.find((r) => r.id === 3)).toMatchObject({ payment_status: null, payment_amount_cents: null });
    });

    it('findAllForAdmin skips the payments query entirely when no row has a group_id', async () => {
      dataSource.query.mockImplementation((sql: string) => {
        if (sql.includes('JOIN services s')) return Promise.resolve([{ id: 1, group_id: null, service_name: 'Coupe Femme' }]);
        if (sql.includes('FROM reservation_addons')) return Promise.resolve([]);
        throw new Error(`Unexpected query: ${sql}`);
      });

      await expect(service.findAllForAdmin()).resolves.toEqual([expect.objectContaining({ payment_status: null })]);
    });

    it('rejects an addon id that does not exist', async () => {
      serviceRepo.findOne.mockResolvedValue(MANICURE);
      addonRepo.find.mockResolvedValue([]); // none found for the requested id

      await expect(
        service.createManual({
          serviceId: 7,
          clientName: 'Test',
          clientEmail: 'test@example.com',
          clientPhone: '0600000000',
          date: '2099-01-01',
          startTime: '10:00',
          addonIds: [999],
        } as any),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects an addon that belongs to a different service', async () => {
      serviceRepo.findOne.mockResolvedValue(HAIRCUT); // booking Coupe Femme (id 1)...
      addonRepo.find.mockResolvedValue([NAIL_ART]); // ...but Nail Art belongs to service 7

      await expect(
        service.createManual({
          serviceId: 1,
          clientName: 'Test',
          clientEmail: 'test@example.com',
          clientPhone: '0600000000',
          date: '2099-01-01',
          startTime: '10:00',
          addonIds: [50],
        } as any),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects an inactive addon on the public booking flow (create), which requires active addons', async () => {
      serviceRepo.findOne.mockResolvedValue(MANICURE);
      addonRepo.find.mockResolvedValue([{ ...NAIL_ART, active: false }]);

      await expect(
        service.create({
          serviceId: 7,
          clientName: 'Test',
          clientEmail: 'test@example.com',
          clientPhone: '0600000000',
          date: '2099-01-01',
          startTime: '10:00',
          addonIds: [50],
        } as any),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  it('createManual books consecutive guests back-to-back, in order', async () => {
    serviceRepo.findOne.mockImplementation(({ where }: { where: { id: number } }) =>
      Promise.resolve(where.id === 1 ? HAIRCUT : MANICURE),
    );
    noOverlap();

    const result = await service.createManual({
      serviceId: 1,
      clientName: 'Mother',
      clientEmail: 'mother@example.com',
      clientPhone: '0600000000',
      date: '2099-01-01',
      startTime: '10:00',
      status: 'confirmed',
      additionalGuests: [{ name: 'Daughter', serviceId: 7 }],
    } as any);

    expect(result.guests).toHaveLength(2);
    expect(result.guests[0]).toMatchObject({ name: 'Mother', startTime: '10:00', endTime: '10:45' });
    expect(result.guests[1]).toMatchObject({ name: 'Daughter', startTime: '10:45', endTime: '11:15' });
    expect(result.endTime).toBe('11:15');
    expect(mailService.sendStatusUpdate).toHaveBeenCalled();
  });

  it('remove throws NotFoundException when nothing was deleted', async () => {
    dataSource.query.mockResolvedValue([]);
    reservationRepo.delete.mockResolvedValue({ affected: 0 });
    await expect(service.remove(999)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('remove notifies the client when deleting a pending reservation', async () => {
    dataSource.query.mockResolvedValue([
      {
        group_id: null,
        client_name: 'Alice',
        client_email: 'alice@example.com',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        status: 'pending',
        service_name: 'Coupe Femme',
        at_client_home: false,
        client_address: null,
      },
    ]);
    reservationRepo.delete.mockResolvedValue({ affected: 1 });

    await service.remove(1);

    expect(mailService.sendStatusUpdate).toHaveBeenCalledWith(expect.objectContaining({ clientEmail: 'alice@example.com', status: 'cancelled' }));
  });

  it('remove notifies the client when deleting a confirmed reservation', async () => {
    dataSource.query.mockResolvedValue([
      {
        group_id: null,
        client_name: 'Alice',
        client_email: 'alice@example.com',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        status: 'confirmed',
        service_name: 'Coupe Femme',
        at_client_home: false,
        client_address: null,
      },
    ]);
    reservationRepo.delete.mockResolvedValue({ affected: 1 });

    await service.remove(1);

    expect(mailService.sendStatusUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }));
  });

  it('remove does not notify the client when deleting an already refused/cancelled/completed reservation', async () => {
    for (const status of ['refused', 'cancelled', 'completed']) {
      mailService.sendStatusUpdate.mockClear();
      dataSource.query.mockResolvedValue([
        {
          group_id: null,
          client_name: 'Alice',
          client_email: 'alice@example.com',
          reservation_date: '2099-01-01',
          start_time: '10:00',
          end_time: '10:45',
          status,
          service_name: 'Coupe Femme',
          at_client_home: false,
          client_address: null,
        },
      ]);
      reservationRepo.delete.mockResolvedValue({ affected: 1 });

      await service.remove(1);

      expect(mailService.sendStatusUpdate).not.toHaveBeenCalled();
    }
  });

  it('removeGroup notifies the client when deleting a pending/confirmed group', async () => {
    dataSource.query.mockResolvedValue([
      {
        client_name: 'Mother',
        client_email: 'mother@example.com',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        status: 'confirmed',
        service_name: 'Coupe Femme',
        at_client_home: false,
        client_address: null,
      },
      {
        client_name: 'Daughter',
        client_email: 'mother@example.com',
        reservation_date: '2099-01-01',
        start_time: '10:45',
        end_time: '11:15',
        status: 'confirmed',
        service_name: 'Manucure Classique',
        at_client_home: false,
        client_address: null,
      },
    ]);
    reservationRepo.delete.mockResolvedValue({ affected: 2 });

    await service.removeGroup('some-group');

    expect(mailService.sendStatusUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'cancelled',
        guests: [
          expect.objectContaining({ name: 'Mother' }),
          expect.objectContaining({ name: 'Daughter' }),
        ],
      }),
    );
  });

  it('removeGroup does not notify when deleting an already refused group', async () => {
    dataSource.query.mockResolvedValue([
      {
        client_name: 'Mother',
        client_email: 'mother@example.com',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        status: 'refused',
        service_name: 'Coupe Femme',
        at_client_home: false,
        client_address: null,
      },
    ]);
    reservationRepo.delete.mockResolvedValue({ affected: 1 });

    await service.removeGroup('some-group');

    expect(mailService.sendStatusUpdate).not.toHaveBeenCalled();
  });

  it('findByGroupId returns the booking group, mapped by guest', async () => {
    dataSource.query.mockResolvedValue([
      {
        client_name: 'Mother',
        client_email: 'mother@example.com',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        status: 'confirmed',
        service_name: 'Coupe Femme',
      },
    ]);

    const result = await service.findByGroupId('11111111-1111-1111-1111-111111111111');

    expect(result.status).toBe('confirmed');
    expect(result.guests).toHaveLength(1);
    expect(result.guests[0]).toMatchObject({ name: 'Mother', serviceName: 'Coupe Femme' });
  });

  describe('findByGroupId — what cancelling would do to the payment', () => {
    const row = (date: string) => [
      { client_name: 'M', client_email: 'm@e.com', reservation_date: date, start_time: '10:00', end_time: '10:45', status: 'confirmed', service_name: 'Coupe', at_client_home: false, client_address: null, paid_on_site: false },
    ];
    const farDate = '2099-01-01';
    const pastDate = '2000-01-01';

    it("an unconfirmed hold is 'release'", async () => {
      dataSource.query.mockResolvedValue(row(farDate));
      paymentsService.findByGroupId.mockResolvedValue({ status: 'authorized', amount_cents: 1800 });
      expect((await service.findByGroupId('g')).payment?.cancelOutcome).toBe('release');
    });

    it("a captured payment is 'refund', whatever the date", async () => {
      paymentsService.findByGroupId.mockResolvedValue({ status: 'paid', amount_cents: 1800 });
      dataSource.query.mockResolvedValue(row(farDate));
      expect((await service.findByGroupId('g')).payment?.cancelOutcome).toBe('refund');
      dataSource.query.mockResolvedValue(row(pastDate));
      expect((await service.findByGroupId('g')).payment?.cancelOutcome).toBe('refund');
    });

    it('a refunded or cancelled payment has nothing to announce', async () => {
      dataSource.query.mockResolvedValue(row(farDate));
      paymentsService.findByGroupId.mockResolvedValue({ status: 'refunded', amount_cents: 1800 });
      expect((await service.findByGroupId('g')).payment?.cancelOutcome).toBeNull();
    });
  });

  it('findByGroupId throws NotFoundException for an unknown group', async () => {
    dataSource.query.mockResolvedValue([]);
    await expect(service.findByGroupId('unknown')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('cancelByGroupId throws NotFoundException for an unknown group', async () => {
    dataSource.query.mockResolvedValue([]);
    await expect(service.cancelByGroupId('unknown', 'Empêchement')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('cancelByGroupId refuses to re-cancel an already cancelled group', async () => {
    dataSource.query.mockResolvedValue([{ status: 'cancelled' }]);
    await expect(service.cancelByGroupId('some-group', 'Empêchement')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('cancelByGroupId refuses to cancel a completed booking', async () => {
    dataSource.query.mockResolvedValue([{ status: 'completed' }]);
    await expect(service.cancelByGroupId('some-group', 'Empêchement')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('cancelByGroupId cancels a pending booking, notifies the client and pushes to the admin', async () => {
    dataSource.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT status')) return [{ status: 'pending', client_name: 'Mother', reservation_date: '2099-01-01' }];
      return [
        {
          client_name: 'Mother',
          client_email: 'mother@example.com',
          client_phone: '0600000000',
          reservation_date: '2099-01-01',
          start_time: '10:00',
          end_time: '10:45',
          service_name: 'Coupe Femme',
        },
      ];
    });
    reservationRepo.update.mockResolvedValue({ affected: 1 });

    await service.cancelByGroupId('some-group', 'Empêchement de dernière minute');

    // One atomic write: status + reason on every live row of the group.
    expect(reservationRepo.update).toHaveBeenCalledWith(
      { group_id: 'some-group', status: expect.anything() },
      { status: 'cancelled', cancellation_reason: 'Empêchement de dernière minute' },
    );
    expect(mailService.sendStatusUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }));
    expect(pushService.notifyAdmins).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Rendez-vous annulé par le client',
        body: expect.stringContaining('Empêchement de dernière minute'),
      }),
    );
    // The push alone can be missed (offline, push not enabled) — email is
    // the reliable fallback so the admin never simply doesn't find out.
    expect(mailService.sendAdminCancellationNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        clientName: 'Mother',
        clientEmail: 'mother@example.com',
        clientPhone: '0600000000',
        cancellationReason: 'Empêchement de dernière minute',
      }),
    );
  });

  describe('cancelByGroupId — online payment refund', () => {
    // Formats a future Date into the {reservation_date, start_time} pair
    // cancelByGroupId reads to compute how much notice was given.
    function futureAppointment(hoursFromNow: number) {
      const d = new Date(Date.now() + hoursFromNow * 3600_000);
      const pad = (n: number) => String(n).padStart(2, '0');
      return {
        reservation_date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        start_time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
      };
    }

    function mockCancelQueries(appointment: { reservation_date: string; start_time: string }) {
      dataSource.query.mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT status')) return [{ status: 'pending', client_name: 'Mother', ...appointment }];
        return [
          {
            client_name: 'Mother',
            client_email: 'mother@example.com',
            client_phone: '0600000000',
            ...appointment,
            end_time: appointment.start_time,
            service_name: 'Coupe Femme',
          },
        ];
      });
      reservationRepo.update.mockResolvedValue({ affected: 1 });
    }

    it('refunds a captured payment in full', async () => {
      paymentsService.findByGroupId.mockResolvedValue({ status: 'paid', stripe_payment_intent_id: 'pi_123' });
      mockCancelQueries(futureAppointment(72));

      await service.cancelByGroupId('some-group', 'Empêchement');

      expect(paymentsService.refund).toHaveBeenCalledWith('some-group');
      expect(mailService.sendAdminCancellationNotification).toHaveBeenCalledWith(expect.objectContaining({ paymentRefunded: true }));
      expect(pushService.notifyAdmins).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('paiement remboursé') }));
    });

    it('refunds in full even when cancelled shortly before the appointment (no deadline policy)', async () => {
      paymentsService.findByGroupId.mockResolvedValue({ status: 'paid', stripe_payment_intent_id: 'pi_123' });
      mockCancelQueries(futureAppointment(2)); // only 2h notice

      await service.cancelByGroupId('some-group', 'Empêchement');

      expect(paymentsService.refund).toHaveBeenCalledWith('some-group');
      expect(mailService.sendAdminCancellationNotification).toHaveBeenCalledWith(expect.objectContaining({ paymentRefunded: true }));
    });

    it('still cancels the booking even if the Stripe refund call fails', async () => {
      paymentsService.findByGroupId.mockResolvedValue({ status: 'paid', stripe_payment_intent_id: 'pi_123' });
      paymentsService.refund.mockRejectedValue(new Error('Stripe is down'));
      mockCancelQueries(futureAppointment(72));

      await service.cancelByGroupId('some-group', 'Empêchement');

      expect(reservationRepo.update).toHaveBeenCalledWith({ group_id: 'some-group', status: expect.anything() }, expect.objectContaining({ status: 'cancelled' }));
      expect(mailService.sendAdminCancellationNotification).toHaveBeenCalledWith(expect.objectContaining({ paymentRefunded: false }));
    });

    it('releases the hold (no refund) when cancelled before the appointment was ever confirmed', async () => {
      paymentsService.findByGroupId.mockResolvedValue({ status: 'authorized', stripe_payment_intent_id: 'pi_123' });
      mockCancelQueries(futureAppointment(2)); // nothing was charged yet

      await service.cancelByGroupId('some-group', 'Empêchement');

      expect(paymentsService.cancelAuthorization).toHaveBeenCalledWith('some-group');
      expect(paymentsService.refund).not.toHaveBeenCalled();
      expect(mailService.sendAdminCancellationNotification).toHaveBeenCalledWith(expect.objectContaining({ paymentRefunded: true }));
    });

    it('leaves paymentRefunded null when there was never an online payment', async () => {
      paymentsService.findByGroupId.mockResolvedValue(null);
      mockCancelQueries(futureAppointment(72));

      await service.cancelByGroupId('some-group', 'Empêchement');

      expect(paymentsService.refund).not.toHaveBeenCalled();
      expect(mailService.sendAdminCancellationNotification).toHaveBeenCalledWith(expect.objectContaining({ paymentRefunded: null }));
    });
  });

  describe('updateGroupStatus — payment settlement', () => {
    function mockGroupStatusQueries(distinctStatuses: string[]) {
      dataSource.query.mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT DISTINCT status')) return distinctStatuses.map((status) => ({ status }));
        return [
          {
            client_name: 'Client',
            client_email: 'client@example.com',
            reservation_date: '2026-01-01',
            start_time: '10:00',
            end_time: '10:45',
            at_client_home: false,
            client_address: null,
            service_name: 'Coupe Femme',
          },
        ];
      });
      reservationRepo.update.mockResolvedValue({ affected: 1 });
    }

    it('captures the held payment once the whole group is confirmed', async () => {
      mockGroupStatusQueries(['confirmed']);

      await service.updateGroupStatus('group-1', 'confirmed');

      expect(paymentsService.capture).toHaveBeenCalledWith('group-1');
      expect(paymentsService.cancelAuthorization).not.toHaveBeenCalled();
    });

    it('releases the hold instead of charging when the group is refused', async () => {
      mockGroupStatusQueries(['refused']);

      await service.updateGroupStatus('group-1', 'refused');

      expect(paymentsService.cancelAuthorization).toHaveBeenCalledWith('group-1');
      expect(paymentsService.capture).not.toHaveBeenCalled();
    });

    it('leaves the payment untouched for any other status transition', async () => {
      mockGroupStatusQueries(['completed']);

      await service.updateGroupStatus('group-1', 'completed');

      expect(paymentsService.capture).not.toHaveBeenCalled();
      expect(paymentsService.cancelAuthorization).not.toHaveBeenCalled();
    });
  });

  describe('updateStatus — payment settlement (single reservation in a group)', () => {
    function mockSingleStatusQueries(distinctStatuses: string[]) {
      dataSource.query.mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT DISTINCT status')) return distinctStatuses.map((status) => ({ status }));
        return [
          {
            group_id: 'group-1',
            client_name: 'Client',
            client_email: 'client@example.com',
            reservation_date: '2026-01-01',
            start_time: '10:00',
            end_time: '10:45',
            service_name: 'Coupe Femme',
            at_client_home: false,
            client_address: null,
          },
        ];
      });
      reservationRepo.update.mockResolvedValue({ affected: 1 });
    }

    it('captures once the last guest in the group also becomes confirmed', async () => {
      mockSingleStatusQueries(['confirmed']);

      await service.updateStatus(1, 'confirmed');

      expect(paymentsService.capture).toHaveBeenCalledWith('group-1');
    });

    it('does not capture yet while other guests in the group are still pending', async () => {
      mockSingleStatusQueries(['confirmed', 'pending']);

      await service.updateStatus(1, 'confirmed');

      expect(paymentsService.capture).not.toHaveBeenCalled();
    });
  });

  describe('updateStatus / updateGroupStatus — points trigger', () => {
    function mockSingleRow() {
      reservationRepo.update.mockResolvedValue({ affected: 1 });
      dataSource.query.mockResolvedValue([
        {
          group_id: null,
          client_name: 'Jeanne',
          client_email: 'jeanne@example.com',
          reservation_date: '2026-01-01',
          start_time: '10:00',
          end_time: '10:45',
          at_client_home: false,
          client_address: null,
          service_name: 'Coupe Femme',
        },
      ]);
    }

    it('updateStatus awards points when a reservation becomes completed', async () => {
      mockSingleRow();
      await service.updateStatus(1, 'completed');
      expect(rewardsService.onReservationsCompleted).toHaveBeenCalledWith([1]);
    });

    it('updateStatus does not award points for any other status', async () => {
      mockSingleRow();
      await service.updateStatus(1, 'confirmed');
      expect(rewardsService.onReservationsCompleted).not.toHaveBeenCalled();
    });

    it('updateGroupStatus awards points for every reservation of the group', async () => {
      reservationRepo.update.mockResolvedValue({ affected: 2 });
      dataSource.query.mockImplementation(async (sql: string) =>
        sql.includes('SELECT id FROM reservations') ? [{ id: 10 }, { id: 11 }] : [{ client_name: 'Jeanne', client_email: 'j@e.com', reservation_date: '2026-01-01', start_time: '10:00', end_time: '10:45', at_client_home: false, client_address: null, service_name: 'Coupe Femme' }],
      );

      await service.updateGroupStatus('group-1', 'completed');

      expect(rewardsService.onReservationsCompleted).toHaveBeenCalledWith([10, 11]);
    });
  });

  describe('promotions', () => {
    const STUDENT_RATE = { id: 1, label: 'Tarif étudiant', discount_percent: 10, requires_code: false, code: null, active: true };
    const WELCOME_CODE = { id: 2, label: 'Bienvenue', discount_percent: 20, requires_code: true, code: 'BIENVENUE20', active: true };

    it('resolvePublicGuestDiscounts applies a selectable rate only to the guest who picked it', async () => {
      promotionsService.findSelectable.mockResolvedValue([STUDENT_RATE]);
      const guests = [
        { name: 'Étudiante', serviceId: 1, addonIds: [], promotionId: 1 },
        { name: 'Sa mère', serviceId: 1, addonIds: [] },
      ];
      const result = (await (service as any).resolvePublicGuestDiscounts(guests, undefined, null)).discounts;
      expect(result).toEqual([
        { promotionId: 1, discountPercent: 10, codeApplied: false },
        { promotionId: null, discountPercent: 0, codeApplied: false },
      ]);
    });

    it('a fixed-euro reward code (0%) keeps the guest\'s own rate and is still marked as applied', async () => {
      promotionsService.findSelectable.mockResolvedValue([STUDENT_RATE]);
      promotionsService.findByCode.mockResolvedValue({ id: 3, label: 'Fidélité — 5 €', discount_percent: 0, discount_cents: 500, requires_code: true, code: 'FID5', client_id: 7 });
      const guests = [{ name: 'Étudiante', serviceId: 1, addonIds: [], promotionId: 1 }];
      const result = (await (service as any).resolvePublicGuestDiscounts(guests, 'fid5', 7)).discounts;
      expect(result).toEqual([{ promotionId: 1, discountPercent: 10, codeApplied: true }]);
    });

    it('resolvePublicGuestDiscounts rejects a promotionId not in the selectable list', async () => {
      promotionsService.findSelectable.mockResolvedValue([STUDENT_RATE]);
      const guests = [{ name: 'Test', serviceId: 1, addonIds: [], promotionId: 999 }];
      await expect((service as any).resolvePublicGuestDiscounts(guests, undefined, null)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('resolvePublicGuestDiscounts applies a valid promo code to every guest without their own rate', async () => {
      promotionsService.findSelectable.mockResolvedValue([]);
      promotionsService.findByCode.mockResolvedValue(WELCOME_CODE);
      const guests = [
        { name: 'Alice', serviceId: 1, addonIds: [] },
        { name: 'Bob', serviceId: 1, addonIds: [] },
      ];
      const result = (await (service as any).resolvePublicGuestDiscounts(guests, 'bienvenue20', null)).discounts;
      expect(result).toEqual([
        { promotionId: 2, discountPercent: 20, codeApplied: true },
        { promotionId: 2, discountPercent: 20, codeApplied: true },
      ]);
    });

    it("resolvePublicGuestDiscounts stacks a guest's own rate with the order-wide code (rate first, then the code)", async () => {
      promotionsService.findSelectable.mockResolvedValue([STUDENT_RATE]);
      promotionsService.findByCode.mockResolvedValue(WELCOME_CODE);
      const guests = [
        { name: 'Étudiante', serviceId: 1, addonIds: [], promotionId: 1 },
        { name: 'Sa mère', serviceId: 1, addonIds: [] },
      ];
      const result = (await (service as any).resolvePublicGuestDiscounts(guests, 'bienvenue20', null)).discounts;
      expect(result).toEqual([
        { promotionId: 1, discountPercent: 28, codeApplied: true }, // 10% rate then 20% code = 28%
        { promotionId: 2, discountPercent: 20, codeApplied: true }, // the code alone
      ]);
    });

    it('resolvePublicGuestDiscounts gives no discount when neither a rate nor a code is given', async () => {
      promotionsService.findSelectable.mockResolvedValue([]);
      const guests = [{ name: 'Test', serviceId: 1, addonIds: [] }];
      const result = (await (service as any).resolvePublicGuestDiscounts(guests, undefined, null)).discounts;
      expect(result).toEqual([{ promotionId: null, discountPercent: 0, codeApplied: false }]);
    });

    it('resolveAdminPromotion applies any active promotion by id, code-based or not', async () => {
      promotionsService.findAll.mockResolvedValue([STUDENT_RATE, WELCOME_CODE]);
      const result = await (service as any).resolveAdminPromotion(2);
      expect(result).toEqual({ id: 2, discountPercent: 20 });
    });

    it('resolveAdminPromotion rejects an inactive promotion', async () => {
      promotionsService.findAll.mockResolvedValue([{ ...STUDENT_RATE, active: false }]);
      await expect((service as any).resolveAdminPromotion(1)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('resolveAdminPromotion returns null when no id is given', async () => {
      expect(await (service as any).resolveAdminPromotion(undefined)).toBeNull();
      expect(await (service as any).resolveAdminPromotion(null)).toBeNull();
    });

    it('createManual stores the resolved promotion_id and discount_percent on the reservation', async () => {
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      noOverlap();
      promotionsService.findAll.mockResolvedValue([STUDENT_RATE]);

      const inserts: any[] = [];
      dataSource.transaction.mockImplementationOnce(async (fn) => {
        const manager = {
          query: jest.fn(),
          insert: jest.fn(async (entity: unknown, payload: unknown) => {
            inserts.push({ entity, payload });
            return { identifiers: [{ id: 300 }] };
          }),
        };
        return fn(manager);
      });

      await service.createManual({
        serviceId: 1,
        clientName: 'Test',
        clientEmail: 'test@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '10:00',
        promotionId: 1,
      } as any);

      const reservationInsert = inserts.find((i) => !Array.isArray(i.payload));
      expect(reservationInsert.payload).toMatchObject({ promotion_id: 1, discount_percent: 10 });
    });

    it('createManual defaults to no discount when no promotion is given', async () => {
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      noOverlap();

      const inserts: any[] = [];
      dataSource.transaction.mockImplementationOnce(async (fn) => {
        const manager = {
          query: jest.fn(),
          insert: jest.fn(async (entity: unknown, payload: unknown) => {
            inserts.push({ entity, payload });
            return { identifiers: [{ id: 301 }] };
          }),
        };
        return fn(manager);
      });

      await service.createManual({
        serviceId: 1,
        clientName: 'Test',
        clientEmail: 'test@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '10:00',
      } as any);

      const reservationInsert = inserts.find((i) => !Array.isArray(i.payload));
      expect(reservationInsert.payload).toMatchObject({ promotion_id: null, discount_percent: 0 });
    });

    it("createManual applies a guest's own tarif spécial to that guest ONLY, not to the whole group (regression: was leaking to every prestation in the order)", async () => {
      serviceRepo.findOne.mockImplementation(({ where }: { where: { id: number } }) =>
        Promise.resolve(where.id === 1 ? HAIRCUT : MANICURE),
      );
      noOverlap();
      promotionsService.findAll.mockResolvedValue([STUDENT_RATE]);

      const inserts: any[] = [];
      dataSource.transaction.mockImplementationOnce(async (fn) => {
        const manager = {
          query: jest.fn(),
          insert: jest.fn(async (_entity: unknown, payload: unknown) => {
            inserts.push(payload);
            return { identifiers: [{ id: inserts.length + 400 }] };
          }),
        };
        return fn(manager);
      });

      await service.createManual({
        serviceId: 1,
        clientName: 'Étudiante',
        clientEmail: 'test@example.com',
        clientPhone: '0600000000',
        date: '2099-01-01',
        startTime: '10:00',
        promotionId: 1, // her own "tarif étudiant"
        additionalGuests: [{ name: 'Sa mère', serviceId: 7 }], // no promotion of her own
      } as any);

      const reservationInserts = inserts.filter((p) => !Array.isArray(p));
      expect(reservationInserts).toHaveLength(2);
      expect(reservationInserts[0]).toMatchObject({ client_name: 'Étudiante', promotion_id: 1, discount_percent: 10 });
      expect(reservationInserts[1]).toMatchObject({ client_name: 'Sa mère', promotion_id: null, discount_percent: 0 });
    });
  });

  describe('updateReservation', () => {
    it('throws NotFoundException when the reservation does not exist', async () => {
      reservationRepo.findOne.mockResolvedValue(null);
      await expect(service.updateReservation(999, { notes: 'x' })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws NotFoundException when moved to a service that does not exist', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
      });
      serviceRepo.findOne.mockResolvedValue(null);

      await expect(service.updateReservation(1, { serviceId: 999 })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('updates simple fields and recomputes end_time from the (possibly new) service duration', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
      });
      serviceRepo.findOne.mockResolvedValue(MANICURE); // 30 min, was Coupe Femme (45 min)
      dataSource.query.mockResolvedValue([]);
      noOverlap();

      await service.updateReservation(1, { serviceId: 7, clientName: 'Alice Updated' });

      expect(dataSource.transaction).toHaveBeenCalled();
    });

    describe('online payment already made', () => {
      const existing = {
        id: 1,
        group_id: 'group-1',
        service_id: 1,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
        promotion_id: null,
        discount_percent: 0,
        discount_cents: 0,
      };

      beforeEach(() => {
        reservationRepo.findOne.mockResolvedValue(existing);
        dataSource.query.mockResolvedValue([]);
        noOverlap();
        paymentsService.findByGroupId.mockResolvedValue({ status: 'paid', amount_cents: 4500 });
      });

      it('warns that the amount charged does not follow a change of prestation', async () => {
        serviceRepo.findOne.mockResolvedValue(MANICURE);

        const result = await service.updateReservation(1, { serviceId: 7 });

        expect(result.paymentWarning).toContain('45');
        expect(result.paymentWarning).toContain('Stripe');
      });

      it('stays silent for an edit that does not change the price', async () => {
        serviceRepo.findOne.mockResolvedValue(HAIRCUT);

        const result = await service.updateReservation(1, { notes: 'Rappeler', clientPhone: '0611111111' });

        expect(result.paymentWarning).toBeNull();
      });

      it('stays silent when nothing was paid online', async () => {
        paymentsService.findByGroupId.mockResolvedValue(null);
        serviceRepo.findOne.mockResolvedValue(MANICURE);

        const result = await service.updateReservation(1, { serviceId: 7 });

        expect(result.paymentWarning).toBeNull();
      });
    });

    it('applies a new promotion when promotionId is provided', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
        promotion_id: null,
        discount_percent: 0,
      });
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      dataSource.query.mockResolvedValue([]);
      noOverlap();
      promotionsService.findAll.mockResolvedValue([{ id: 5, active: true, discount_percent: 15 }]);

      let updatePayload: any = null;
      dataSource.transaction.mockImplementationOnce(async (fn) => {
        const manager = { query: jest.fn(), update: jest.fn((_entity, _id, payload) => (updatePayload = payload)), delete: jest.fn(), insert: jest.fn() };
        return fn(manager);
      });

      await service.updateReservation(1, { promotionId: 5 });

      expect(updatePayload).toMatchObject({ promotion_id: 5, discount_percent: 15 });
    });

    it('clears the promotion when promotionId is explicitly null', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
        promotion_id: 5,
        discount_percent: 15,
      });
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      dataSource.query.mockResolvedValue([]);
      noOverlap();

      let updatePayload: any = null;
      dataSource.transaction.mockImplementationOnce(async (fn) => {
        const manager = { query: jest.fn(), update: jest.fn((_entity, _id, payload) => (updatePayload = payload)), delete: jest.fn(), insert: jest.fn() };
        return fn(manager);
      });

      await service.updateReservation(1, { promotionId: null });

      expect(updatePayload).toMatchObject({ promotion_id: null, discount_percent: 0 });
    });

    it('keeps the existing promotion untouched when promotionId is omitted', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
        promotion_id: 5,
        discount_percent: 15,
      });
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      dataSource.query.mockResolvedValue([]);
      noOverlap();

      let updatePayload: any = null;
      dataSource.transaction.mockImplementationOnce(async (fn) => {
        const manager = { query: jest.fn(), update: jest.fn((_entity, _id, payload) => (updatePayload = payload)), delete: jest.fn(), insert: jest.fn() };
        return fn(manager);
      });

      await service.updateReservation(1, { notes: 'unrelated change' });

      expect(updatePayload).toMatchObject({ promotion_id: 5, discount_percent: 15 });
      expect(promotionsService.findAll).not.toHaveBeenCalled();
    });

    it('does not conflict with itself when saved unchanged (same slot)', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
      });
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      dataSource.query.mockResolvedValue([]);
      // The overlap query excludes this row's own id — simulate that by
      // returning no OTHER rows, same as noOverlap().
      noOverlap();

      await expect(service.updateReservation(1, {})).resolves.toEqual({ paymentWarning: null });
    });

    it('throws ConflictException when the edited slot overlaps a different reservation', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
      });
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      dataSource.query.mockResolvedValue([]);
      reservationRepo.createQueryBuilder.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([{ start_time: '10:30', end_time: '11:15', at_client_home: false }]),
      });

      await expect(service.updateReservation(1, { startTime: '10:30' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('allows a genuinely overlapping edit when allowOverlap is set', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
      });
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      dataSource.query.mockResolvedValue([]);
      // No createQueryBuilder call expected — allowOverlap skips the "others"
      // lookup entirely, same as createManual.
      reservationRepo.createQueryBuilder.mockImplementation(() => {
        throw new Error('should not query for overlaps when allowOverlap is true');
      });

      await expect(service.updateReservation(1, { startTime: '10:30', allowOverlap: true })).resolves.toEqual({ paymentWarning: null });
    });

    it('replaces reservation_addons when addonIds is provided', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 7,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:30',
        notes: '',
        at_client_home: false,
        client_address: null,
      });
      serviceRepo.findOne.mockResolvedValue(MANICURE);
      addonRepo.find.mockResolvedValue([{ id: 50, service_id: 7, name: 'Nail Art', extra_price_cents: 1000, extra_duration_minutes: 15, active: true }]);
      noOverlap();

      let deleteCall: unknown;
      let insertCall: unknown;
      dataSource.transaction.mockImplementationOnce(async (fn) => {
        const manager = {
          query: jest.fn(),
          update: jest.fn(),
          delete: jest.fn((...args) => {
            deleteCall = args;
          }),
          insert: jest.fn((...args) => {
            insertCall = args;
          }),
        };
        return fn(manager);
      });

      await service.updateReservation(1, { addonIds: [50] });

      expect(deleteCall).toBeTruthy();
      expect(insertCall).toBeTruthy();
    });

    it('keeps the existing addon snapshot when addonIds is not provided', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 7,
        client_name: 'Alice',
        client_email: 'a@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
      });
      serviceRepo.findOne.mockResolvedValue(MANICURE);
      dataSource.query.mockResolvedValue([{ name: 'Nail Art', extra_price_cents: 1000, extra_duration_minutes: 15 }]);
      noOverlap();

      let deleteCalled = false;
      dataSource.transaction.mockImplementationOnce(async (fn) => {
        const manager = {
          query: jest.fn(),
          update: jest.fn(),
          delete: jest.fn(() => {
            deleteCalled = true;
          }),
          insert: jest.fn(),
        };
        return fn(manager);
      });

      await service.updateReservation(1, { clientName: 'Alice Updated' });

      expect(deleteCalled).toBe(false);
    });

    it('re-sends the booking-received email to a corrected address when a pending reservation\'s email was a typo', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'alice@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
        status: 'pending',
        group_id: null,
      });
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      dataSource.query.mockResolvedValue([]);
      noOverlap();

      await service.updateReservation(1, { clientEmail: 'alice@example.fr' });

      expect(mailService.sendBookingReceived).toHaveBeenCalledWith(
        expect.objectContaining({ clientEmail: 'alice@example.fr' }),
      );
      expect(mailService.sendStatusUpdate).not.toHaveBeenCalled();
    });

    it('re-sends the confirmation email to a corrected address when a confirmed reservation\'s email was a typo', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'alice@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
        status: 'confirmed',
        group_id: null,
      });
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      dataSource.query.mockResolvedValue([]);
      noOverlap();

      await service.updateReservation(1, { clientEmail: 'alice@example.fr' });

      expect(mailService.sendStatusUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ clientEmail: 'alice@example.fr', status: 'confirmed' }),
      );
      expect(mailService.sendBookingReceived).not.toHaveBeenCalled();
    });

    it('does not re-send any email when the address is unchanged', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'alice@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
        status: 'confirmed',
        group_id: null,
      });
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      dataSource.query.mockResolvedValue([]);
      noOverlap();

      await service.updateReservation(1, { notes: 'unrelated change' });

      expect(mailService.sendBookingReceived).not.toHaveBeenCalled();
      expect(mailService.sendStatusUpdate).not.toHaveBeenCalled();
    });

    it('does not re-send an email for a cancelled reservation even if the address changes', async () => {
      reservationRepo.findOne.mockResolvedValue({
        id: 1,
        service_id: 1,
        client_name: 'Alice',
        client_email: 'alice@example.com',
        client_phone: '0600000000',
        reservation_date: '2099-01-01',
        start_time: '10:00',
        end_time: '10:45',
        notes: '',
        at_client_home: false,
        client_address: null,
        status: 'cancelled',
        group_id: null,
      });
      serviceRepo.findOne.mockResolvedValue(HAIRCUT);
      dataSource.query.mockResolvedValue([]);
      noOverlap();

      await service.updateReservation(1, { clientEmail: 'alice@example.fr' });

      expect(mailService.sendBookingReceived).not.toHaveBeenCalled();
      expect(mailService.sendStatusUpdate).not.toHaveBeenCalled();
    });
  });

  describe('dispatchDueReminders', () => {
    function partsInHours(hoursFromNow: number): { date: string; time: string } {
      const at = new Date(Date.now() + hoursFromNow * 60 * 60 * 1000);
      const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
      const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
      return { date, time };
    }

    it('sends a reminder for a confirmed booking within the next 24h and marks it sent', async () => {
      const { date, time } = partsInHours(20);
      reservationRepo.update.mockResolvedValue({ affected: 1 });
      dataSource.query.mockResolvedValue([
        {
          id: 1,
          group_id: null,
          client_name: 'Alice',
          client_email: 'alice@example.com',
          reservation_date: date,
          start_time: time,
          end_time: time,
          service_name: 'Coupe Femme',
        },
      ]);

      await service.dispatchDueReminders();

      expect(mailService.sendReminder).toHaveBeenCalledWith(
        expect.objectContaining({ clientEmail: 'alice@example.com' }),
      );
      expect(reservationRepo.update).toHaveBeenCalledWith([1], { reminder_sent: true });
    });

    it('does not remind a booking more than 24h away', async () => {
      const { date, time } = partsInHours(48);
      dataSource.query.mockResolvedValue([
        {
          id: 2,
          group_id: null,
          client_name: 'Bob',
          client_email: 'bob@example.com',
          reservation_date: date,
          start_time: time,
          end_time: time,
          service_name: 'Coupe Homme',
        },
      ]);

      await service.dispatchDueReminders();

      expect(mailService.sendReminder).not.toHaveBeenCalled();
      expect(reservationRepo.update).not.toHaveBeenCalled();
    });

    it('does not remind a booking that has already passed', async () => {
      const { date, time } = partsInHours(-2);
      dataSource.query.mockResolvedValue([
        {
          id: 3,
          group_id: null,
          client_name: 'Carl',
          client_email: 'carl@example.com',
          reservation_date: date,
          start_time: time,
          end_time: time,
          service_name: 'Coupe Homme',
        },
      ]);

      await service.dispatchDueReminders();

      expect(mailService.sendReminder).not.toHaveBeenCalled();
    });

    it('sends a single combined reminder per group instead of one per guest', async () => {
      const { date, time } = partsInHours(10);
      reservationRepo.update.mockResolvedValue({ affected: 2 });
      dataSource.query.mockResolvedValue([
        {
          id: 10,
          group_id: 'group-a',
          client_name: 'Mother',
          client_email: 'mother@example.com',
          reservation_date: date,
          start_time: time,
          end_time: time,
          service_name: 'Coupe Femme',
        },
        {
          id: 11,
          group_id: 'group-a',
          client_name: 'Daughter',
          client_email: 'mother@example.com',
          reservation_date: date,
          start_time: time,
          end_time: time,
          service_name: 'Manucure Classique',
        },
      ]);

      await service.dispatchDueReminders();

      expect(mailService.sendReminder).toHaveBeenCalledTimes(1);
      expect(mailService.sendReminder).toHaveBeenCalledWith(expect.objectContaining({ guests: expect.arrayContaining([
        expect.objectContaining({ name: 'Mother' }),
        expect.objectContaining({ name: 'Daughter' }),
      ]) }));
      expect(reservationRepo.update).toHaveBeenCalledWith([10, 11], { reminder_sent: true });
    });
  });

  describe('create — personal reward code', () => {
    it("remembers the code a booking spent, even when the guest also has their own tarif", async () => {
      const repos: Record<string, unknown> = {
        [DailyHours.name]: { findOne: jest.fn().mockResolvedValue({ date: '2099-01-01', is_closed: false }) },
        [DailyHoursRange.name]: { find: jest.fn().mockResolvedValue([{ open_time: '10:00', close_time: '12:00' }]) },
        [Reservation.name]: { createQueryBuilder: () => ({ select: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getMany: jest.fn().mockResolvedValue([]) }) },
      };
      (dataSource as any).getRepository = (entity: { name: string }) => repos[entity.name];
      serviceRepo.findOne.mockResolvedValue({ ...HAIRCUT, price_cents: 3000 });
      promotionsService.findSelectable.mockResolvedValue([{ id: 9, discount_percent: 10 }]);
      promotionsService.findByCode.mockResolvedValue({ id: 42, discount_percent: 0, discount_cents: 500, client_id: 5 });
      (promotionsService as any).markUsed = jest.fn().mockResolvedValue(true);
      const inserts: Record<string, unknown>[] = [];
      dataSource.transaction.mockImplementationOnce(async (fn) =>
        fn({ query: jest.fn(), insert: jest.fn(async (_e: unknown, payload: Record<string, unknown>) => (inserts.push(payload), { identifiers: [{ id: 1 }] })) }),
      );

      await service.create(
        { serviceId: 1, clientName: 'Alice', clientEmail: 'a@e.com', clientPhone: '0600000000', date: '2099-01-01', startTime: '10:00', promotionId: 9, promoCode: 'ABCD2345' } as any,
        5,
      );

      expect(inserts[0]).toEqual(expect.objectContaining({ promotion_id: 9, reward_code_id: 42 }));
    });

    it('spends a single-use euro bon for a guest without account, €30 off', async () => {
      const repos: Record<string, unknown> = {
        [DailyHours.name]: { findOne: jest.fn().mockResolvedValue({ date: '2099-01-01', is_closed: false }) },
        [DailyHoursRange.name]: { find: jest.fn().mockResolvedValue([{ open_time: '10:00', close_time: '12:00' }]) },
        [Reservation.name]: { createQueryBuilder: () => ({ select: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getMany: jest.fn().mockResolvedValue([]) }) },
      };
      (dataSource as any).getRepository = (entity: { name: string }) => repos[entity.name];
      serviceRepo.findOne.mockResolvedValue({ ...HAIRCUT, price_cents: 4500 });
      promotionsService.findSelectable.mockResolvedValue([]);
      promotionsService.findByCode.mockResolvedValue({ id: 77, discount_percent: 0, discount_cents: 3000, client_id: null, single_use: true });
      const markUsed = jest.fn().mockResolvedValue(true);
      (promotionsService as any).markUsed = markUsed;
      const inserts: Record<string, unknown>[] = [];
      dataSource.transaction.mockImplementationOnce(async (fn) =>
        fn({ query: jest.fn(), insert: jest.fn(async (_e: unknown, payload: Record<string, unknown>) => (inserts.push(payload), { identifiers: [{ id: 1 }] })) }),
      );

      await service.create({ serviceId: 1, clientName: 'Gagnante', clientEmail: 'g@e.com', clientPhone: '0600000000', date: '2099-01-01', startTime: '10:00', promoCode: 'CONCOURS30' } as any);

      expect(markUsed).toHaveBeenCalledWith(77);
      expect(inserts[0]).toEqual(expect.objectContaining({ discount_cents: 3000, reward_code_id: 77, promotion_id: 77 }));
    });

    it('keeps the tagged-link source of an online booking, and drops a malformed one', async () => {
      const repos: Record<string, unknown> = {
        [DailyHours.name]: { findOne: jest.fn().mockResolvedValue({ date: '2099-01-01', is_closed: false }) },
        [DailyHoursRange.name]: { find: jest.fn().mockResolvedValue([{ open_time: '10:00', close_time: '12:00' }]) },
        [Reservation.name]: { createQueryBuilder: () => ({ select: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getMany: jest.fn().mockResolvedValue([]) }) },
      };
      (dataSource as any).getRepository = (entity: { name: string }) => repos[entity.name];
      serviceRepo.findOne.mockResolvedValue({ ...HAIRCUT, price_cents: 3000 });
      promotionsService.findSelectable.mockResolvedValue([]);
      const inserts: Record<string, unknown>[] = [];
      const capture = async (fn: (m: unknown) => unknown) =>
        fn({ query: jest.fn(), insert: jest.fn(async (_e: unknown, payload: Record<string, unknown>) => (inserts.push(payload), { identifiers: [{ id: 1 }] })) });
      dataSource.transaction.mockImplementationOnce(capture).mockImplementationOnce(capture);
      const booking = { serviceId: 1, clientName: 'Alice', clientEmail: 'a@e.com', clientPhone: '0600000000', date: '2099-01-01', startTime: '10:00' };

      await service.create({ ...booking, source: 'Instagram' } as any);
      await service.create({ ...booking, source: 'not valid!' } as any);

      expect(inserts[0]).toEqual(expect.objectContaining({ source: 'instagram' }));
      expect(inserts[1]).toEqual(expect.objectContaining({ source: null }));
    });
  });

  describe('cancelByGroupId — guards', () => {
    function mockFirstRow(row: Record<string, unknown>) {
      dataSource.query.mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT status')) return [{ client_name: 'Mother', reservation_date: '2099-01-01', start_time: '10:00', ...row }];
        return [{ client_name: 'Mother', client_email: 'm@e.com', client_phone: '06', start_time: '10:00', end_time: '10:45', service_name: 'Coupe' }];
      });
    }

    it('refuses to cancel a booking the admin already refused', async () => {
      mockFirstRow({ status: 'refused' });
      await expect(service.cancelByGroupId('g', 'x')).rejects.toBeInstanceOf(BadRequestException);
      expect(reservationRepo.update).not.toHaveBeenCalled();
    });

    it('refuses to cancel (and so to refund) once the appointment has started', async () => {
      mockFirstRow({ status: 'confirmed', reservation_date: '2020-01-01' });
      paymentsService.findByGroupId.mockResolvedValue({ status: 'paid' });

      await expect(service.cancelByGroupId('g', 'x')).rejects.toBeInstanceOf(BadRequestException);
      expect(reservationRepo.update).not.toHaveBeenCalled();
      expect(paymentsService.refund).not.toHaveBeenCalled();
    });

    it('a second simultaneous cancel does not refund twice', async () => {
      mockFirstRow({ status: 'confirmed' });
      reservationRepo.update.mockResolvedValue({ affected: 0 });
      paymentsService.findByGroupId.mockResolvedValue({ status: 'paid' });

      await expect(service.cancelByGroupId('g', 'x')).rejects.toBeInstanceOf(BadRequestException);
      expect(paymentsService.refund).not.toHaveBeenCalled();
      expect(pushService.notifyAdmins).not.toHaveBeenCalled();
    });

    it('closes the checkout when the client cancels before ever paying', async () => {
      mockFirstRow({ status: 'pending' });
      reservationRepo.update.mockResolvedValue({ affected: 1 });
      paymentsService.findByGroupId.mockResolvedValue({ status: 'pending' });

      await service.cancelByGroupId('g', 'x');

      expect(paymentsService.markAbandoned).toHaveBeenCalledWith('g');
      expect(paymentsService.refund).not.toHaveBeenCalled();
    });
  });

  describe('admin cancellation / deletion — online payment follows', () => {
    function mockQueries(opts: { current?: string; distinct?: string[]; promotionId?: number; live?: boolean }) {
      dataSource.query.mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT DISTINCT status')) return (opts.distinct ?? []).map((status) => ({ status }));
        if (sql.startsWith('SELECT status')) return [{ status: opts.current }];
        if (sql.includes('unnest(ARRAY[reward_code_id, promotion_id])')) return opts.promotionId ? [{ promotion_id: opts.promotionId }] : [];
        if (sql.includes("status NOT IN ('cancelled', 'refused')")) return opts.live ? [{ '?column?': 1 }] : [];
        if (sql.includes('SELECT id FROM reservations')) return [{ id: 1 }];
        return [
          {
            group_id: 'group-1',
            client_name: 'Client',
            client_email: 'c@e.com',
            reservation_date: '2099-01-01',
            start_time: '10:00',
            end_time: '10:45',
            status: opts.current,
            promotion_id: opts.promotionId ?? null,
            at_client_home: false,
            client_address: null,
            service_name: 'Coupe',
          },
        ];
      });
      reservationRepo.update.mockResolvedValue({ affected: 1 });
      reservationRepo.delete.mockResolvedValue({ affected: 1 });
    }

    it('updateStatus cancelled releases the hold / refunds, like refused does', async () => {
      mockQueries({ current: 'confirmed', distinct: ['cancelled'] });

      await expect(service.updateStatus(1, 'cancelled')).resolves.toEqual({ paymentWarning: null });

      expect(paymentsService.cancelAuthorization).toHaveBeenCalledWith('group-1');
    });

    it('updateGroupStatus cancelled settles the payment too', async () => {
      mockQueries({ current: 'pending', distinct: ['cancelled'] });

      await service.updateGroupStatus('group-1', 'cancelled');

      expect(paymentsService.cancelAuthorization).toHaveBeenCalledWith('group-1');
    });

    it('tells the admin when confirming a booking whose checkout was never completed', async () => {
      mockQueries({ current: 'pending', distinct: ['confirmed'] });
      paymentsService.capture.mockResolvedValue('unpaid');

      const result = await service.updateStatus(1, 'confirmed');

      expect(result.paymentWarning).toContain('pas finalisé');
    });

    it('tells the admin when the capture fails', async () => {
      mockQueries({ current: 'pending', distinct: ['confirmed'] });
      paymentsService.capture.mockRejectedValue(new Error('expired'));

      const result = await service.updateStatus(1, 'confirmed');

      expect(result.paymentWarning).toContain('Stripe');
      expect(reservationRepo.update).toHaveBeenCalled();
    });

    it('tells the admin when the refund fails', async () => {
      mockQueries({ current: 'confirmed', distinct: ['cancelled'] });
      paymentsService.cancelAuthorization.mockRejectedValue(new Error('down'));

      const result = await service.updateStatus(1, 'cancelled');

      expect(result.paymentWarning).toContain('Stripe');
    });

    it('a finished appointment can no longer change status', async () => {
      mockQueries({ current: 'completed' });
      await expect(service.updateStatus(1, 'cancelled')).rejects.toBeInstanceOf(BadRequestException);
      expect(reservationRepo.update).not.toHaveBeenCalled();
    });

    it('a cancelled or refused appointment cannot be marked completed', async () => {
      mockQueries({ current: 'cancelled' });
      await expect(service.updateStatus(1, 'completed')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('a group containing a finished appointment cannot be cancelled', async () => {
      mockQueries({ distinct: ['completed'] });
      await expect(service.updateGroupStatus('group-1', 'cancelled')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('a cancelled booking gives its personal reward code back', async () => {
      mockQueries({ current: 'confirmed', distinct: ['cancelled'], promotionId: 42 });
      await service.updateStatus(1, 'cancelled');
      expect(promotionsService.releaseCodes).toHaveBeenCalledWith([42], { extendIfExpired: true });
    });

    it("the client's own cancellation gives the code back without extending it", async () => {
      dataSource.query.mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT status')) return [{ status: 'confirmed', client_name: 'A', reservation_date: '2099-01-01', start_time: '10:00' }];
        if (sql.includes('unnest(ARRAY[reward_code_id, promotion_id])')) return [{ promotion_id: 42 }];
        return [{ id: 1, client_name: 'A', client_email: 'a@e.com', client_phone: '06', start_time: '10:00', end_time: '10:45', service_name: 'Coupe', reservation_date: '2099-01-01' }];
      });
      reservationRepo.update.mockResolvedValue({ affected: 1 });

      await service.cancelByGroupId('g', 'x');

      expect(promotionsService.releaseCodes).toHaveBeenCalledWith([42], { extendIfExpired: false });
    });

    it('a revived booking spends its reward code again', async () => {
      mockQueries({ current: 'cancelled', distinct: ['confirmed'], promotionId: 42 });
      await service.updateStatus(1, 'confirmed');
      expect(promotionsService.reclaimCodes).toHaveBeenCalledWith([42]);
    });

    it('deleting an upcoming booking releases the hold once no live booking is left in the group', async () => {
      mockQueries({ current: 'confirmed', live: false, promotionId: 42 });

      await service.remove(1);

      expect(paymentsService.cancelAuthorization).toHaveBeenCalledWith('group-1');
      expect(promotionsService.releaseCodes).toHaveBeenCalledWith([42], { extendIfExpired: true });
    });

    it('deleting one guest leaves the group payment alone while others are still live', async () => {
      mockQueries({ current: 'confirmed', live: true });

      await service.remove(1);

      expect(paymentsService.cancelAuthorization).not.toHaveBeenCalled();
    });

    it('deleting a finished booking never touches the payment', async () => {
      mockQueries({ current: 'completed', live: false });

      await service.remove(1);

      expect(paymentsService.cancelAuthorization).not.toHaveBeenCalled();
      expect(paymentsService.refund).not.toHaveBeenCalled();
    });

    it('removeGroup releases the payment of an upcoming group', async () => {
      mockQueries({ current: 'pending', live: false });

      await service.removeGroup('group-1');

      expect(paymentsService.cancelAuthorization).toHaveBeenCalledWith('group-1');
    });

    it('surfaces a failed release when deleting', async () => {
      mockQueries({ current: 'confirmed', live: false });
      paymentsService.cancelAuthorization.mockRejectedValue(new Error('down'));

      const result = await service.remove(1);

      expect(result.paymentWarning).toContain('Stripe');
    });
  });

  describe('findByGroupId — canCancel', () => {
    function mockGroup(status: string, date: string) {
      dataSource.query.mockResolvedValue([{ client_name: 'A', client_email: 'a@e.com', reservation_date: date, start_time: '10:00', end_time: '10:45', status, service_name: 'Coupe', at_client_home: false, client_address: null, paid_on_site: false }]);
    }

    it('is true for an upcoming live booking', async () => {
      mockGroup('confirmed', '2099-01-01');
      expect((await service.findByGroupId('g')).canCancel).toBe(true);
    });

    it('is false once the appointment is past, or when not live', async () => {
      mockGroup('confirmed', '2020-01-01');
      expect((await service.findByGroupId('g')).canCancel).toBe(false);
      mockGroup('refused', '2099-01-01');
      expect((await service.findByGroupId('g')).canCancel).toBe(false);
    });
  });

  describe('dispatchAbandonedCheckouts', () => {
    beforeEach(() => {
      dataSource.query.mockImplementation(async (sql: string) => {
        if (sql.includes('JOIN payments')) return [{ group_id: 'group-1' }];
        return [{ client_name: 'A', client_email: 'a@e.com', reservation_date: '2099-01-01', start_time: '10:00', end_time: '10:45', at_client_home: false, client_address: null, service_name: 'Coupe', id: 1 }];
      });
      reservationRepo.update.mockResolvedValue({ affected: 1 });
    });

    it('releases a booking whose checkout is still unpaid, and tells the client', async () => {
      paymentsService.findByGroupId.mockResolvedValue({ status: 'pending' });

      await service.dispatchAbandonedCheckouts();

      expect(paymentsService.markAbandoned).toHaveBeenCalledWith('group-1');
      expect(reservationRepo.update).toHaveBeenCalledWith({ group_id: 'group-1', status: 'pending' }, expect.objectContaining({ status: 'cancelled' }));
      expect(mailService.sendStatusUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }));
    });

    it('keeps a booking that was in fact paid (missed webhook found by the sync)', async () => {
      paymentsService.findByGroupId.mockResolvedValue({ status: 'authorized' });

      await service.dispatchAbandonedCheckouts();

      expect(paymentsService.syncPending).toHaveBeenCalledWith('group-1');
      expect(paymentsService.markAbandoned).not.toHaveBeenCalled();
      expect(reservationRepo.update).not.toHaveBeenCalled();
    });
  });
});
