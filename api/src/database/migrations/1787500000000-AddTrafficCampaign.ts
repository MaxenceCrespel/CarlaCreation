import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTrafficCampaign1787500000000 implements MigrationInterface {
  name = 'AddTrafficCampaign1787500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Provenance d'un lien marqué (?source=instagram…), voir common/traffic-campaign.ts.
    await queryRunner.query(`ALTER TABLE "page_views" ADD COLUMN "campaign" VARCHAR(30);`);
    await queryRunner.query(`ALTER TABLE "reservations" ADD COLUMN "source" VARCHAR(30);`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "reservations" DROP COLUMN "source";`);
    await queryRunner.query(`ALTER TABLE "page_views" DROP COLUMN "campaign";`);
  }
}
