import { MigrationInterface, QueryRunner } from 'typeorm';

export class Init1795931096058 implements MigrationInterface {
  name = 'Init1795931096058';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "recordings" (
                "id" SERIAL NOT NULL,
                "title" character varying NOT NULL,
                "filename" character varying NOT NULL,
                "durationSec" real NOT NULL DEFAULT '0',
                "source" character varying NOT NULL,
                "createdById" integer,
                "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "PK_8c3247d5ee4551d59bb2115a484" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "users" (
                "id" SERIAL NOT NULL,
                "name" character varying NOT NULL,
                "phone" character varying,
                "role" character varying NOT NULL DEFAULT 'resident',
                "extension" character varying,
                "sipPassword" character varying NOT NULL,
                "pushPlatform" character varying,
                "pushToken" character varying,
                "voipPushToken" character varying,
                "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "UQ_6e6f95b0af4fc2295ccf8653d34" UNIQUE ("extension"),
                CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "broadcasts" (
                "id" SERIAL NOT NULL,
                "title" character varying NOT NULL,
                "recordingId" integer NOT NULL,
                "status" character varying NOT NULL DEFAULT 'draft',
                "scheduledAt" TIMESTAMP WITH TIME ZONE,
                "maxAttempts" integer NOT NULL,
                "retryDelaySec" integer NOT NULL,
                "createdById" integer,
                "startedAt" TIMESTAMP WITH TIME ZONE,
                "completedAt" TIMESTAMP WITH TIME ZONE,
                "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "PK_b0586900034d0726bbdcb1b21b2" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "broadcast_targets" (
                "id" SERIAL NOT NULL,
                "broadcastId" integer NOT NULL,
                "userId" integer NOT NULL,
                "status" character varying NOT NULL DEFAULT 'pending',
                "attempts" integer NOT NULL DEFAULT '0',
                "lastRingAt" TIMESTAMP WITH TIME ZONE,
                "answeredAt" TIMESTAMP WITH TIME ZONE,
                "listenedSec" integer NOT NULL DEFAULT '0',
                "listenedFully" boolean NOT NULL DEFAULT false,
                "playCount" integer NOT NULL DEFAULT '0',
                "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "PK_1f49ab0f8107dfd7c07420130cb" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_0687bd05ed538b327119b84fbf" ON "broadcast_targets" ("status")
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "IDX_e8b044fdd85b1f16c48eae50ad" ON "broadcast_targets" ("broadcastId", "userId")
        `);
    await queryRunner.query(`
            ALTER TABLE "broadcasts"
            ADD CONSTRAINT "FK_f27c2a7e067c409656e3691c804" FOREIGN KEY ("recordingId") REFERENCES "recordings"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "broadcast_targets"
            ADD CONSTRAINT "FK_8f467694a502c911d3d809f2cfc" FOREIGN KEY ("broadcastId") REFERENCES "broadcasts"("id") ON DELETE CASCADE ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "broadcast_targets"
            ADD CONSTRAINT "FK_be0890bf9beab590cdf023aade6" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            ALTER TABLE "broadcast_targets" DROP CONSTRAINT "FK_be0890bf9beab590cdf023aade6"
        `);
    await queryRunner.query(`
            ALTER TABLE "broadcast_targets" DROP CONSTRAINT "FK_8f467694a502c911d3d809f2cfc"
        `);
    await queryRunner.query(`
            ALTER TABLE "broadcasts" DROP CONSTRAINT "FK_f27c2a7e067c409656e3691c804"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_e8b044fdd85b1f16c48eae50ad"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_0687bd05ed538b327119b84fbf"
        `);
    await queryRunner.query(`
            DROP TABLE "broadcast_targets"
        `);
    await queryRunner.query(`
            DROP TABLE "broadcasts"
        `);
    await queryRunner.query(`
            DROP TABLE "users"
        `);
    await queryRunner.query(`
            DROP TABLE "recordings"
        `);
  }
}
