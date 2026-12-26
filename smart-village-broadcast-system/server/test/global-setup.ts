import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

/**
 * e2e 테스트 전체에서 한 번 실행된다 (vitest.config.e2e.ts 의 globalSetup).
 *
 * 테스트용 Postgres 컨테이너를 띄우고, 접속 URL 을 테스트 파일에 전달한다.
 * 테스트가 끝나면 반환한 teardown 함수가 컨테이너를 삭제한다.
 * Docker 데몬만 켜져 있으면 된다.
 */
export default async function setup(project: TestProject) {
  // E2E_DATABASE_URL 을 직접 지정하면 컨테이너를 띄우지 않고 그 DB 를 쓴다 (CI 의 서비스 DB 등)
  const external = process.env.E2E_DATABASE_URL;
  if (external) {
    project.provide('e2eDatabaseUrl', external);
    return;
  }

  // infra/docker-compose.yml 과 같은 버전
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    'postgres:17.6',
  )
    .withDatabase('svbs_test')
    .withUsername('svbs')
    .withPassword('svbs')
    .start();

  project.provide('e2eDatabaseUrl', container.getConnectionUri());

  return async () => {
    await container.stop();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    e2eDatabaseUrl: string;
  }
}
