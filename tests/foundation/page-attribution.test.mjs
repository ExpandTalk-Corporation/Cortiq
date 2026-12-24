import { test } from 'node:test';
import { runSqlFixture } from './run-sql.mjs';

test('PostgreSQL: conversions know their page, and the page funnel counts real signals or says null', () =>
  runSqlFixture(new URL('./page-attribution.sql', import.meta.url)));
