import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Promotion } from '../../database/entities/promotion.entity';
import { CreatePromotionDto, UpdatePromotionDto } from './dto/promotion.dto';

function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

// Avoids visually ambiguous characters (0/O, 1/I) since this ends up typed
// by hand into the booking form's promo-code field.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateRandomCode(): string {
  let code = '';
  for (let i = 0; i < 8; i += 1) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

// Un code qui ne sert qu'une fois : code personnel (fidélité, anniversaire)
// ou bon en euros créé dans l'admin.
export function isSingleUseCode(p: Pick<Promotion, 'client_id' | 'single_use'>): boolean {
  return p.client_id != null || p.single_use === true;
}

const SINGLE_USE_SQL = '(client_id IS NOT NULL OR single_use = true)';

async function uniqueRandomCode(repo: Repository<Promotion>): Promise<string> {
  let code = generateRandomCode();
  for (let attempts = 1; attempts < 5 && (await repo.findOne({ where: { code } })); attempts += 1) {
    code = generateRandomCode();
  }
  return code;
}

@Injectable()
export class PromotionsService {
  constructor(@InjectRepository(Promotion) private readonly promotionRepo: Repository<Promotion>) {}

  findAll(): Promise<Promotion[]> {
    return this.promotionRepo.find({ order: { created_at: 'DESC' } });
  }

  // For the public booking page's "tarif spécial" dropdown — only active,
  // non-code promotions are ever offered for direct selection.
  findSelectable(): Promise<Promotion[]> {
    return this.promotionRepo.find({ where: { active: true, requires_code: false }, order: { label: 'ASC' } });
  }

  // clientId = the logged-in client, if any. A personal reward code
  // (client_id set) is only valid for its owner, and only until used.
  async findByCode(code: string, clientId: number | null = null): Promise<Promotion> {
    const promotion = await this.promotionRepo.findOne({ where: { code: normalizeCode(code), active: true, requires_code: true } });
    // Same message for "not yours" as for "unknown": don't reveal that a
    // personal code exists.
    if (!promotion || (promotion.client_id != null && promotion.client_id !== clientId)) {
      throw new NotFoundException('Code promo invalide ou expiré.');
    }
    if (promotion.used_at) throw new NotFoundException('Ce code promo a déjà été utilisé.');
    if (promotion.expires_at && promotion.expires_at.getTime() < Date.now()) throw new NotFoundException('Ce code promo a expiré.');
    return promotion;
  }

  // Atomic claim: only one concurrent booking can win a single-use code.
  async markUsed(id: number): Promise<boolean> {
    const result = await this.promotionRepo
      .createQueryBuilder()
      .update(Promotion)
      .set({ used_at: () => 'now()' })
      .where('id = :id AND used_at IS NULL', { id })
      .execute();
    return (result.affected ?? 0) > 0;
  }

  // A single-use code (personal reward or admin bon) is spent by the booking
  // that uses it: when that booking is cancelled/refused/deleted the code
  // comes back, and is spent again if the booking is revived. Shared admin
  // codes have no single-use state, so they are never touched.
  // `extendIfExpired` is for cancellations the client did not choose (the
  // salon refused, cancelled or deleted the booking): a code that ran out
  // meanwhile comes back for one more month rather than being lost to the
  // salon's decision. Never for a client's own cancellation — otherwise
  // booking and cancelling right before the deadline would keep a code alive
  // forever.
  async releaseCodes(promotionIds: number[], opts: { extendIfExpired?: boolean } = {}): Promise<void> {
    if (promotionIds.length === 0) return;
    await this.promotionRepo
      .createQueryBuilder()
      .update(Promotion)
      .set(
        opts.extendIfExpired
          ? { used_at: null, expires_at: () => `CASE WHEN expires_at IS NOT NULL AND expires_at < now() THEN now() + interval '1 month' ELSE expires_at END` }
          : { used_at: null },
      )
      .where(`id IN (:...ids) AND ${SINGLE_USE_SQL} AND used_at IS NOT NULL`, { ids: promotionIds })
      .execute();
  }

  async reclaimCodes(promotionIds: number[]): Promise<void> {
    if (promotionIds.length === 0) return;
    await this.promotionRepo
      .createQueryBuilder()
      .update(Promotion)
      .set({ used_at: () => 'now()' })
      .where(`id IN (:...ids) AND ${SINGLE_USE_SQL} AND used_at IS NULL`, { ids: promotionIds })
      .execute();
  }

  async releaseUse(id: number): Promise<void> {
    await this.promotionRepo.update(id, { used_at: null });
  }

  // Issues a fresh, randomly-generated one-time code for an automated
  // reward (loyalty milestone, birthday) — see RewardsService. Reuses the
  // exact same Promotion row/redemption path as an admin-created code
  // (findByCode above), so nothing about the booking flow needs to know
  // these codes exist. Unlike admin codes, they are single-use and tied
  // to their owner via client_id/used_at (enforced in findByCode).
  async createAutoCode(
    label: string,
    discountPercent: number,
    clientId: number,
    // amountCents: fixed euro reward instead of a percentage; manager: run
    // inside the caller's transaction (points redemption).
    opts: { amountCents?: number; expiresAt?: Date; manager?: EntityManager } = {},
  ): Promise<Promotion> {
    const repo = opts.manager ? opts.manager.getRepository(Promotion) : this.promotionRepo;
    const code = await uniqueRandomCode(repo);

    const promotion = repo.create({
      label,
      discount_percent: opts.amountCents ? 0 : discountPercent,
      discount_cents: opts.amountCents ?? null,
      expires_at: opts.expiresAt ?? null,
      requires_code: true,
      code,
      active: true,
      client_id: clientId,
    });
    return repo.save(promotion);
  }

  async create(dto: CreatePromotionDto): Promise<Promotion> {
    if (dto.amountCents !== undefined) return this.createVoucher(dto);
    if (dto.discountPercent === undefined) throw new BadRequestException('Indiquez un pourcentage de réduction.');
    const requiresCode = dto.requiresCode ?? false;
    if (requiresCode && !dto.code) {
      throw new BadRequestException('Un code est requis pour ce type de promotion.');
    }
    const code = requiresCode ? normalizeCode(dto.code!) : null;
    if (code) {
      const existing = await this.promotionRepo.findOne({ where: { code } });
      if (existing) throw new ConflictException('Ce code promo existe déjà.');
    }

    const promotion = this.promotionRepo.create({
      label: dto.label.trim(),
      discount_percent: dto.discountPercent,
      requires_code: requiresCode,
      code,
      active: true,
    });
    return this.promotionRepo.save(promotion);
  }

  // Bon en euros (concours, cadeau) : un code à usage unique, valable pour
  // n'importe qui, avec une date limite facultative. Sans code fourni, un
  // code aléatoire facile à recopier est généré.
  private async createVoucher(dto: CreatePromotionDto): Promise<Promotion> {
    const code = dto.code?.trim() ? normalizeCode(dto.code) : await uniqueRandomCode(this.promotionRepo);
    const existing = await this.promotionRepo.findOne({ where: { code } });
    if (existing) throw new ConflictException('Ce code promo existe déjà.');

    let expiresAt: Date | null = null;
    if (dto.expiresOn) {
      // Valable jusqu'à la fin de ce jour, heure de Paris (TZ du serveur).
      expiresAt = new Date(`${dto.expiresOn}T23:59:59.999`);
      if (Number.isNaN(expiresAt.getTime())) throw new BadRequestException("Date d'expiration invalide.");
      if (expiresAt.getTime() < Date.now()) throw new BadRequestException("La date d'expiration est déjà passée.");
    }

    const promotion = this.promotionRepo.create({
      label: dto.label.trim(),
      discount_percent: 0,
      discount_cents: dto.amountCents!,
      requires_code: true,
      code,
      active: true,
      single_use: true,
      expires_at: expiresAt,
    });
    return this.promotionRepo.save(promotion);
  }

  async update(id: number, dto: UpdatePromotionDto): Promise<Promotion> {
    const promotion = await this.promotionRepo.findOne({ where: { id } });
    if (!promotion) throw new NotFoundException('Promotion introuvable.');

    if (dto.label !== undefined) promotion.label = dto.label.trim();
    // Un montant en euros reste un montant : pas de pourcentage dessus.
    if (dto.discountPercent !== undefined && !promotion.discount_cents) promotion.discount_percent = dto.discountPercent;
    if (dto.active !== undefined) promotion.active = dto.active;
    if (dto.code !== undefined && promotion.requires_code) {
      const normalized = normalizeCode(dto.code);
      const existing = await this.promotionRepo.findOne({ where: { code: normalized } });
      if (existing && existing.id !== id) throw new ConflictException('Ce code promo existe déjà.');
      promotion.code = normalized;
    }

    return this.promotionRepo.save(promotion);
  }

  async remove(id: number): Promise<void> {
    const result = await this.promotionRepo.delete(id);
    if (result.affected === 0) throw new NotFoundException('Promotion introuvable.');
  }
}
