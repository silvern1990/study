import { DataSource } from 'typeorm';
import { configuration } from './configuration.js';

/**
 * TypeORM CLI(migration:generate / run / revert) 전용 DataSource.
 * Nest 앱을 띄우지 않으므로 ConfigModule 대신 .env 를 직접 읽는다.
 * 컴파일된 dist/config/data-source.js 를 대상으로 실행한다.
 */
try {
  process.loadEnvFile();
} catch {
  // .env 가 없으면 이미 설정된 환경변수만 사용
}

const { database } = configuration();

export default new DataSource({
  type: 'postgres',
  url: database.url,
  entities: [`${import.meta.dirname}/../**/*.entity.js`],
  migrations: [`${import.meta.dirname}/../migrations/*.js`],
});
