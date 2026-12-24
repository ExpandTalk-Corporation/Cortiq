// An order counts once and currencies are never added together (20261231200039_ecommerce_orders.sql, ecommerce-tracking).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSqlFixture } from './run-sql.mjs';
import { currencyCode } from '../../supabase/functions/_shared/currency.ts';

test('PostgreSQL: one order once, one total per currency', () => runSqlFixture(new URL('./ecommerce-orders.sql', import.meta.url)));

test('a missing or invalid currency is unknown, never SEK', () => {
  assert.equal(currencyCode('eur', 'SEK'), 'EUR');
  assert.equal(currencyCode(undefined, ' sek '), 'SEK');
  assert.equal(currencyCode(undefined, undefined), null);
  assert.equal(currencyCode('kr'), null);
});
