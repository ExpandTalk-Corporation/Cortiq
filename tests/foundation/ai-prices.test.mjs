import { test } from 'node:test';
import { runSqlFixture } from './run-sql.mjs';

test('PostgreSQL: AI cost uses each model\'s own price, cached tokens and the long-prompt price; unknown is null', () =>
  runSqlFixture(new URL('./ai-prices.sql', import.meta.url)));
