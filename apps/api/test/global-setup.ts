import { ensureDatabase } from './database';
import { testEnv } from './helpers';

/**
 * Integration tests need a real Postgres with pgvector (vector and full-text
 * SQL cannot be mocked meaningfully). Locally that is `docker compose up -d db`;
 * in CI it is a service container. Tests use their own `_test` database.
 */
export default function setup(): void {
  ensureDatabase(testEnv().DATABASE_URL);
}
