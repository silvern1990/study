import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { User } from './user.entity.js';
import { UsersService } from './users.service.js';

// 대역은 팩토리로 만들어 테스트마다 새로 생성한다.
// (한 테스트에서 설정한 mockResolvedValue/mockRejectedValue 가 다음 테스트로 새지 않도록)

/** 주입받는 Repository<User> 대역 */
const createUsersRepo = () => ({
  find: vi.fn(),
  findOneBy: vi.fn(),
  update: vi.fn(),
  createQueryBuilder: vi.fn(),
});

/** dataSource.transaction(cb) 안에서 manager.getRepository(User) 가 돌려줄 대역 */
const createTxRepo = () => ({
  create: vi.fn((data: Partial<User>) => data),
  save: vi.fn(),
  update: vi.fn(),
});

const createDataSource = (txRepo: ReturnType<typeof createTxRepo>) => ({
  transaction: vi.fn((cb: (manager: unknown) => unknown) =>
    cb({ getRepository: () => txRepo }),
  ),
});

const createConfig = () => ({
  get: vi.fn(() => ({ sipDomain: 'sip.test', sipWsUrl: 'ws://sip.test' })),
});

describe('UsersService', () => {
  let service: UsersService;
  let usersRepo: ReturnType<typeof createUsersRepo>;
  let txRepo: ReturnType<typeof createTxRepo>;
  let dataSource: ReturnType<typeof createDataSource>;
  let config: ReturnType<typeof createConfig>;

  /** createQueryBuilder().addSelect().where().getOne() 체인 대역 */
  const mockQueryBuilder = (result: Partial<User> | null) => {
    const qb = {
      addSelect: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      getOne: vi.fn().mockResolvedValue(result),
    };
    usersRepo.createQueryBuilder.mockReturnValue(qb);
    return qb;
  };

  beforeEach(async () => {
    usersRepo = createUsersRepo();
    txRepo = createTxRepo();
    dataSource = createDataSource(txRepo);
    config = createConfig();

    const moduleRef = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getRepositoryToken(User), useValue: usersRepo },
        { provide: DataSource, useValue: dataSource },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();

    service = moduleRef.get(UsersService);
  });

  describe('findOne', () => {
    it('사용자가 있으면 반환한다', async () => {
      usersRepo.findOneBy.mockResolvedValue({ id: 1, name: '홍길동' });

      await expect(service.findOne(1)).resolves.toEqual({
        id: 1,
        name: '홍길동',
      });
      expect(usersRepo.findOneBy).toHaveBeenCalledWith({ id: 1 });
    });

    it('없으면 NotFoundException 을 던진다', async () => {
      usersRepo.findOneBy.mockResolvedValue(null);

      await expect(service.findOne(99)).rejects.toThrow(NotFoundException);
    });
  });

  describe('create', () => {
    it('트랜잭션 안에서 저장하고 extension 을 20000+id 로 설정한다', async () => {
      txRepo.save.mockResolvedValue({ id: 5 });
      mockQueryBuilder({
        id: 5,
        name: '홍길동',
        role: 'resident',
        extension: '20005',
        sipPassword: 'secret',
      });

      const result = await service.create({ name: '홍길동' });

      expect(dataSource.transaction).toHaveBeenCalledOnce();
      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '홍길동',
          phone: null,
          role: 'resident',
          sipPassword: expect.any(String),
        }),
      );
      expect(txRepo.update).toHaveBeenCalledWith(5, { extension: '20005' });
      // 트랜잭션 밖의 주입 리포지토리로는 쓰기를 하지 않아야 한다
      expect(usersRepo.update).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        userId: 5,
        extension: '20005',
        sipDomain: 'sip.test',
        sipWsUrl: 'ws://sip.test',
      });
    });

    it('extension UPDATE 가 실패하면 에러가 전파된다 (트랜잭션 롤백)', async () => {
      txRepo.save.mockResolvedValue({ id: 5 });
      txRepo.update.mockRejectedValue(new Error('db down'));

      await expect(service.create({ name: '홍길동' })).rejects.toThrow(
        'db down',
      );
      expect(usersRepo.createQueryBuilder).not.toHaveBeenCalled();
    });
  });
});
