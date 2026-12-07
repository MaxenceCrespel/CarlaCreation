import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPromotionSingleUse1787600000000 implements MigrationInterface {
  name = 'AddPromotionSingleUse1787600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Bons en euros créés dans l'admin (concours…) : un seul usage, sans compte.
    await queryRunner.query(`ALTER TABLE "promotions" ADD COLUMN "single_use" BOOLEAN NOT NULL DEFAULT false;`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "promotions" DROP COLUMN "single_use";`);
  }
}
