// PGlite for the tests. Creating an empty database (initdb) takes most of a database test's time, so it is done once
// per PGlite and Node version and kept in node_modules/.cache; every `new PGlite()` starts from its own copy of it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite as Base } from '@electric-sql/pglite';

const { version } = JSON.parse(readFileSync(new URL('../../node_modules/@electric-sql/pglite/package.json', import.meta.url), 'utf8'));
const dir = fileURLToPath(new URL('../../node_modules/.cache/cortiq-tests/', import.meta.url));
const file = `${dir}pglite-${version}-node${process.versions.node}.tar`;

if (!existsSync(file)) {
  const db = new Base();
  const dump = Buffer.from(await (await db.dumpDataDir('none')).arrayBuffer());
  await db.close();
  mkdirSync(dir, { recursive: true });
  // Test files run in parallel: write under a name of our own, then rename, so no one reads half a file.
  const own = `${file}.${process.pid}`;
  writeFileSync(own, dump);
  try {
    renameSync(own, file);
  } catch (error) {
    if (!existsSync(file)) throw error; // Windows refuses while another test reads the finished file.
  }
}
const empty = new Blob([readFileSync(file)]);

// A database started from a copy keeps a timer running, so a test file that never closes it would never exit.
const open = new Set();
after(() => Promise.all([...open].map((db) => db.close())));

export class PGlite extends Base {
  constructor(options = {}) {
    super({ loadDataDir: empty, ...options });
    open.add(this);
  }

  async close() {
    open.delete(this);
    await super.close();
  }
}
