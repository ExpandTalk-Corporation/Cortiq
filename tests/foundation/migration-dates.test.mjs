// tests/foundation/migration-dates.test.mjs
// The Supabase CLI takes a migration's version from the leading digits of its file name and records it on the
// remote DB. Versions dated in the future ("latest + 1 day") block every later migration dated before them, so
// every version must be a real YYYYMMDDHHMMSS timestamp, unique, and not later than now (UTC) + 1 day. The chain
// dated up to 2026-12-31 is already applied remotely and is never renamed (LEGACY_FUTURE_CEILING).
// Get the next version with `node scripts/next-migration.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGACY_FUTURE_CEILING, MIGRATIONS_DIR, nextMigrationPrefix, parsePrefix } from '../../scripts/next-migration.mjs';

const STANDARD = /^\d{14}_[a-z0-9_]+\.sql$/;
const DAY_MS = 86_400_000;

// Historical names that predate the convention (Lovable UUID suffixes, two 8-digit versions). All are applied
// on the remote DB under these versions, so they are never renamed. Frozen: never add to this list.
// 20260210_unified_visitors.sql / 20260211_unified_visitors_functions.sql and 20260210000000_unified_visitors.sql /
// 20260210100000_unified_visitors_functions.sql are the same SQL (only comment encoding differs); all four
// versions are applied remotely and do not collide, as the CLI compares the full digit strings.
const FROZEN_NONSTANDARD = new Set([
  '20250708081922_c3c98e14-7050-4436-8d38-c3fa51400a64.sql',
  '20250708082659_d59f7aa2-0f3a-4099-ac69-165aba8d1fe5.sql',
  '20250710091730_e5031388-dbd9-4648-a599-0c1c534ac42f.sql',
  '20250716160444_d7d57952-15de-4a11-8930-346cd17df58a.sql',
  '20250716161757_5c1df008-0e45-410d-9e11-d5972af462d2.sql',
  '20250716232222_16cc1089-d427-4800-819b-9569d81b9b6f.sql',
  '20250717001341_5864c748-23db-4c1d-8d9c-8661d5d03a39.sql',
  '20250717020607_c3224480-b91c-4ba9-b9d8-ed00dfeeb351.sql',
  '20250719041946_e9c94c20-1d1a-4365-9fdc-0406c3221d4b.sql',
  '20250719051110_bf65b883-7f9e-4acf-b2a0-b77f57109357.sql',
  '20250719054801_37e3c4d2-2ce9-42b8-8e12-5248ffbb60cb.sql',
  '20250719093849_213eb216-d57b-4559-b980-6f58f73a6d1f.sql',
  '20250719130058_727f7cec-4148-40b0-a9cb-7134a7d6648e.sql',
  '20250722094551_446fc33d-9c1d-4203-bdb6-b474f67da0ff.sql',
  '20250724171956_e06701e9-26ba-4311-9ffe-a5ff062c4a7c.sql',
  '20250725162323_d24bb49a-880d-45e9-a241-ea043530cbc4.sql',
  '20250725163230_9083e1f2-4951-4cb6-87af-1c1984b4deeb.sql',
  '20250725230017_615f94ae-1c45-4c82-b27f-d85da0adef26.sql',
  '20250725230035_b2155a97-666c-4d17-917f-e01ce1670f2b.sql',
  '20250725231018_366c73d9-1ad3-43a9-8182-e6bfbf5f9ecc.sql',
  '20250725231036_720bda7c-529c-4643-afa9-f20da0f04340.sql',
  '20250726050435_aa25ceb0-0546-4d1f-9d8d-524d53075a47.sql',
  '20250726051004_e79c4e05-2ceb-4945-86b2-e2fd46fff70e.sql',
  '20250731231223_ef4c19d5-dada-473a-9aa3-319a9956fa75.sql',
  '20250804201045_5bbd747b-2643-49c2-9729-b7cc98ab0fee.sql',
  '20250805080159_198737b2-f095-4df9-ada9-4bb4a11e78f3.sql',
  '20250805085208_c46684fb-09e8-4f5a-8756-25a6de2911c0.sql',
  '20250805133103_e09d44e7-f632-4490-a4a6-7b821cee4f01.sql',
  '20250805183803_8a04905a-6f6f-4646-aa03-c327579eda08.sql',
  '20250805185009_a781ddb5-4850-402a-846e-bb8a398994dd.sql',
  '20250805205154_1084e121-b829-4b2b-93a8-8e137d150c5e.sql',
  '20250806073757_5701cc08-542d-4961-879c-5f28427c9b21.sql',
  '20250806095953_cdf9bbb2-f449-48aa-81e1-7adde5e8ef8d.sql',
  '20250806100032_afaf47af-e2c2-493d-9e4e-e84a729f651c.sql',
  '20250806102125_bf892bad-ab9b-43e7-86b9-5585623675b7.sql',
  '20250806161955_011a654d-74aa-4c65-a68f-2c03651fb026.sql',
  '20250806162011_97248a7b-58f9-4d2e-bb50-d77fbb529b3a.sql',
  '20250806194438_7f9c39fc-72f9-42b8-a43a-95efffcc52a7.sql',
  '20250806194534_bedae4f1-3d46-44bd-95ce-f969c18e2cbd.sql',
  '20250807004323_782bffdb-0b3a-4301-8ffc-cb1d8ed09d0a.sql',
  '20250807005255_2eb15205-aeca-4c59-a455-1660b2be4de3.sql',
  '20250807145730_586859fc-7895-4790-912b-bbf80cb78b6d.sql',
  '20251014090954_250b1072-7bb3-4aad-a6bc-8ae92ce15a73.sql',
  '20251029030504_22b79dbc-07c0-4fd2-a2de-2c26b169d324.sql',
  '20251029030803_69435427-0619-448a-b9a6-e5f440683e1f.sql',
  '20251029081737_774cc5a6-bef9-4913-8bc2-7c4c90510072.sql',
  '20251029082514_7d273514-97e2-4d9b-a867-282e015a75fe.sql',
  '20251029100605_811d0f52-cea7-42ba-a659-ab21dc8ad6bb.sql',
  '20251031211219_dd6396fe-9b43-4100-b3b8-529c51540ebb.sql',
  '20251031212003_56e4365a-07a6-4cbe-9569-4e0040b4e20b.sql',
  '20251101175149_a7e04de1-a053-4cf2-aeef-389e6a2641e9.sql',
  '20251103080635_da855b6e-41c7-4ed0-991f-771f106eddaf.sql',
  '20251103114152_42ae7bf6-47e4-4027-8d71-e41cea888f66.sql',
  '20251103114407_539728e2-88c5-4630-a377-34f3212c2460.sql',
  '20251103115830_fa90ab11-4c78-4841-9635-92b314f1e929.sql',
  '20251216062912_138b3af0-dfae-4d99-a049-6dba566c5cf1.sql',
  '20251216063713_690a0e3d-d9da-4c42-a036-55c34535f27b.sql',
  '20251216064711_5bd57a07-fb90-4c17-ad58-9ec1b5d3506d.sql',
  '20251216065046_7f73c8ee-520c-4962-8740-b3d4a983a90e.sql',
  '20251216071701_3456c459-1c7f-4e62-94bd-9182da5a9ed0.sql',
  '20260210_unified_visitors.sql',
  '20260211_unified_visitors_functions.sql',
]);

const migrationFiles = (dir = MIGRATIONS_DIR) =>
  readdirSync(dir).filter((f) => f.endsWith('.sql') && statSync(join(dir, f)).isFile());
const versionOf = (file) => file.match(/^(\d+)_/)?.[1] ?? null;

test('every migration name is standard, or a frozen historical exception', () => {
  const bad = migrationFiles().filter((f) => !STANDARD.test(f) && !FROZEN_NONSTANDARD.has(f));
  assert.deepEqual(bad, [], 'name new migrations <YYYYMMDDHHMMSS>_<snake_case>.sql (node scripts/next-migration.mjs)');
});

test('the frozen list only names files that still exist', () => {
  const files = new Set(migrationFiles());
  assert.deepEqual([...FROZEN_NONSTANDARD].filter((f) => !files.has(f)), []);
});

test('every migration has a version, and no two share one', () => {
  const seen = new Map();
  for (const f of migrationFiles()) {
    const v = versionOf(f);
    assert.ok(v, `${f}: no leading version digits`);
    seen.set(v, [...(seen.get(v) ?? []), f]);
  }
  const dupes = [...seen.values()].filter((fs) => fs.length > 1);
  assert.deepEqual(dupes, [], 'duplicate migration versions');
});

test('every 14-digit version is a valid timestamp, not later than now (UTC) + 1 day', () => {
  const limit = Math.max(Date.now() + DAY_MS, LEGACY_FUTURE_CEILING);
  for (const f of migrationFiles()) {
    const v = versionOf(f);
    if (v.length !== 14) {
      assert.ok(FROZEN_NONSTANDARD.has(f), `${f}: version must be 14 digits`);
      continue;
    }
    const date = parsePrefix(v);
    assert.ok(date, `${f}: ${v} is not a valid YYYYMMDDHHMMSS timestamp`);
    assert.ok(date.getTime() <= limit, `${f}: ${v} is dated in the future; use node scripts/next-migration.mjs`);
  }
});

function dirWith(...files) {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
  for (const f of files) writeFileSync(join(dir, f), '');
  return dir;
}
const at = (iso) => new Date(iso);

test('nextMigrationPrefix: today when the latest is older, latest + 1 s on the same day', () => {
  assert.equal(nextMigrationPrefix(dirWith('20261203000002_a.sql'), at('2026-12-04T09:00:00Z')), '20261204000001');
  assert.equal(nextMigrationPrefix(dirWith('20261204100025_a.sql'), at('2026-12-04T09:00:00Z')), '20261204100026');
  assert.equal(nextMigrationPrefix(dirWith(), at('2026-12-04T09:00:00Z')), '20261204000001');
});

test('nextMigrationPrefix: always a valid timestamp (seconds and minutes roll over)', () => {
  assert.equal(nextMigrationPrefix(dirWith('20261204100059_a.sql'), at('2026-12-04T12:00:00Z')), '20261204100100');
  assert.equal(nextMigrationPrefix(dirWith('20261204235959_a.sql'), at('2026-12-04T12:00:00Z')), '20261205000000');
});

test('nextMigrationPrefix: continues the applied future chain, refuses one dated after it', () => {
  assert.equal(nextMigrationPrefix(dirWith('20261229000001_a.sql'), at('2026-12-08T12:00:00Z')), '20261229000002');
  assert.throws(() => nextMigrationPrefix(dirWith('20270219000002_a.sql'), at('2027-01-04T12:00:00Z')), /after tomorrow/);
  assert.throws(() => nextMigrationPrefix(dirWith('20261299000000_a.sql'), at('2026-12-04T12:00:00Z')), /not a valid/);
});

test('the repo state yields a next prefix (no future-dated migration)', () => {
  assert.match(nextMigrationPrefix(), /^\d{14}$/);
});
