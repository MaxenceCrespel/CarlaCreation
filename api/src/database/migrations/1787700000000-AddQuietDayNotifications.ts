import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddQuietDayNotifications1787700000000 implements MigrationInterface {
  name = 'AddQuietDayNotifications1787700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Une ligne par notification « journée calme » envoyée : une seule par
    // jour, et les idées déjà proposées ne reviennent pas tout de suite.
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "quiet_day_notifications" ("date" TEXT PRIMARY KEY, "idea_keys" TEXT NOT NULL, "sent_at" TIMESTAMPTZ NOT NULL DEFAULT now());`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "quiet_day_notifications";`);
  }
}
