import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { inject } from 'vitest';
import { configuration } from '../src/config/configuration.js';
import { User } from '../src/users/user.entity.js';
import { UsersModule } from '../src/users/users.module.js';

/**
 * Users API e2e 테스트.
 *
 * 실제 HTTP 요청 → 컨트롤러 → 서비스 → 실제 Postgres 까지 통과시킨다.
 * Redis / FreeSWITCH 가 필요 없도록 AppModule 대신 UsersModule 만 띄운다.
 *
 * DB 는 test/global-setup.ts 가 Testcontainers 로 띄운 임시 Postgres 를 쓴다.
 * Docker 만 켜져 있으면 `npm run test:e2e` 하나로 실행된다.
 *
 * 주의: 매 실행마다 스키마를 지우고 다시 만든다(dropSchema).
 *       E2E_DATABASE_URL 로 외부 DB 를 지정할 때는 개발용 DB 를 가리키지 않도록 한다.
 */
const E2E_DATABASE_URL = inject('e2eDatabaseUrl');

describe('Users API (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [configuration] }),
        TypeOrmModule.forRoot({
          type: 'postgres',
          url: E2E_DATABASE_URL,
          autoLoadEntities: true,
          synchronize: true,
          dropSchema: true,
          retryAttempts: 0, // DB 가 없으면 재시도하지 않고 바로 실패
        }),
        UsersModule,
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    // main.ts 와 같은 전역 설정을 적용해야 실제 동작과 같아진다
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    dataSource = moduleRef.get(DataSource);
  });

  beforeEach(async () => {
    // 테스트 간 데이터 격리
    // 테이블 이름을 하드코딩하지 않고 엔티티 메타데이터에서 가져온다 (@Entity('users'))
    const table = dataSource.getMetadata(User).tableName;
    await dataSource.query(`TRUNCATE TABLE "${table}" RESTART IDENTITY CASCADE`);
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('POST /users', () => {
    it('사용자를 만들고 SIP 설정을 반환한다', async () => {
      const res = await request(app.getHttpServer())
        .post('/users')
        .send({ name: '홍길동' })
        .expect(201);

      expect(res.body).toMatchObject({
        userId: 1,
        name: '홍길동',
        role: 'resident',
        extension: '20001',
        broadcastDialPrefix: 'bcast-',
      });
      expect(res.body.sipPassword).toMatch(/^[A-Za-z0-9_-]{16}$/);
    });

    it('name 이 없으면 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/users')
        .send({})
        .expect(400);

      expect(res.body.message).toEqual(
        expect.arrayContaining([expect.stringContaining('name')]),
      );
    });

    it('DTO 에 없는 필드는 무시된다 (whitelist)', async () => {
      await request(app.getHttpServer())
        .post('/users')
        .send({ name: '홍길동', extension: '99999' })
        .expect(201)
        .expect((res) => expect(res.body.extension).toBe('20001'));
    });
  });

  describe('GET /users/:id', () => {
    it('있으면 200, sipPassword 는 응답에 포함되지 않는다', async () => {
      await request(app.getHttpServer())
        .post('/users')
        .send({ name: '홍길동' });

      const res = await request(app.getHttpServer())
        .get('/users/1')
        .expect(200);

      expect(res.body).toMatchObject({ id: 1, name: '홍길동' });
      expect(res.body).not.toHaveProperty('sipPassword');
    });

    it('없으면 404', () =>
      request(app.getHttpServer()).get('/users/999').expect(404));

    it('숫자가 아니면 400 (ParseIntPipe)', () =>
      request(app.getHttpServer()).get('/users/abc').expect(400));
  });
});
