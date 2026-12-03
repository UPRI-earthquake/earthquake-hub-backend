// Readiness: can this backend serve requests that use the database? GET /ready reports it.
// Ready means PostgreSQL answers, the migrations it has run are exactly the ones in this
// backend's src/db/migrations (none pending, none the backend doesn't know), and the tables the
// main flows need exist.
//
// The check only reads. Knex's own migrate.list() isn't used because it creates the
// knex_migrations tables when they're missing, which would race the migrate service.
//
// GET /ready is public, so the check must not be able to slow down other requests, however often
// it's called and however slow the database is:
//   - It has its own pool of one connection, so it never uses the connections API requests need.
//   - Getting that connection, connecting, and each query are limited to READINESS_TIMEOUT_MS.
//   - Only one check runs at a time: requests that arrive during a check wait for its result.
//   - After a failure the pool is replaced, so a connection stuck on a server that stopped
//     answering isn't reused.
const fs = require('fs');
const knex = require('knex');
const knexConfig = require('../db/knexfile');
const logger = require('../middlewares/logger.middleware');

// A database that doesn't answer within this long counts as unavailable.
// Keep it below the Compose health check's timeout.
const READINESS_TIMEOUT_MS = 3000;

// Tables the main flows can't work without: sign-in, sensors, earthquakes, scheduled jobs.
// Looked up by name in the catalog, so the check stays cheap.
const REQUIRED_TABLES = ['accounts', 'devices', 'events', 'job_locks'];

// PostgreSQL's code for "relation does not exist": the migrations have never run
const UNDEFINED_TABLE = '42P01';

const quiet = () => {};
const createPool = () => knex({
  ...knexConfig,
  connection: () => ({
    ...knexConfig.connection(),
    application_name: 'ehub-readiness', // how its connection shows in pg_stat_activity
    connectionTimeoutMillis: READINESS_TIMEOUT_MS, // connecting and logging in
    statement_timeout: READINESS_TIMEOUT_MS, // PostgreSQL cancels a slow query, e.g. one waiting on a lock
    query_timeout: READINESS_TIMEOUT_MS, // the client gives up when the server doesn't answer at all
  }),
  pool: { min: 0, max: 1 },
  acquireConnectionTimeout: READINESS_TIMEOUT_MS,
  // Knex would log every failed connection; report() logs once per change instead
  log: { warn: quiet, error: quiet, deprecate: quiet, debug: quiet },
});

let pool;
const getPool = () => {
  if (!pool) pool = createPool();
  return pool;
};

// Closes the readiness pool. A later check opens a new one.
const closeReadinessPool = async () => {
  const old = pool;
  pool = null;
  if (old) await old.destroy();
};

// The migration files Knex runs: the .js files in the migrations directory, by name. The image's
// files don't change while it runs, so they're read once.
let migrationFiles;
const expectedMigrations = () => {
  if (!migrationFiles) {
    migrationFiles = fs.readdirSync(knexConfig.migrations.directory)
      .filter((file) => file.endsWith('.js'))
      .sort();
  }
  return migrationFiles;
};

const withTimeout = (promise, ms) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const completedMigrations = async (db) => {
  try {
    const rows = await db(knexConfig.migrations.tableName).select('name');
    return new Set(rows.map((row) => row.name));
  } catch (err) {
    if (err.code === UNDEFINED_TABLE) return new Set();
    throw err;
  }
};

const missingTables = async (db) => {
  const names = REQUIRED_TABLES.map(() => '?').join(', ');
  const { rows: [row] } = await db.raw(
    `SELECT ARRAY(SELECT name FROM unnest(ARRAY[${names}]::text[]) AS name WHERE to_regclass(name) IS NULL) AS missing`,
    REQUIRED_TABLES,
  );
  return row.missing;
};

// What the database has. One at a time: a call during a check gets that check's result.
let inFlight = null;
const inspectDatabase = () => {
  if (!inFlight) {
    const db = getPool();
    inFlight = (async () => ({ completed: await completedMigrations(db), missing: await missingTables(db) }))()
      .catch((err) => {
        if (pool === db) closeReadinessPool().catch(quiet);
        throw err;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
};

// The last result, so the log gets one line when readiness changes, not one per check
let lastState;
const report = (body, reason) => {
  const state = JSON.stringify(body);
  if (state !== lastState) {
    lastState = state;
    if (body.ready) logger.info(`Ready: ${reason}`, { label: 'readiness' });
    else logger.warn(`Not ready: ${reason}`, { label: 'readiness' });
  }
  return { ready: body.ready, body };
};

// Never throws. `body` is what GET /ready sends; it names no hosts, users, tables or errors,
// because the endpoint is public. The reason goes to the log.
async function checkReadiness({ timeoutMs = READINESS_TIMEOUT_MS } = {}) {
  let found;
  try {
    found = await withTimeout(inspectDatabase(), timeoutMs);
  } catch (err) {
    return report(
      { ready: false, database: 'unavailable', migrations: 'unchecked', schema: 'unchecked' },
      `PostgreSQL unavailable (${err.message})`,
    );
  }

  let expected;
  try {
    expected = expectedMigrations();
  } catch (err) {
    return report(
      { ready: false, database: 'ok', migrations: 'unchecked', schema: 'unchecked' },
      `can't read the migration files (${err.message})`,
    );
  }

  const known = new Set(expected);
  const unrecognized = [...found.completed].filter((name) => !known.has(name));
  if (unrecognized.length > 0) {
    return report(
      { ready: false, database: 'ok', migrations: 'unrecognized', unrecognizedMigrations: unrecognized.length, schema: 'unchecked' },
      `the database has migrations this backend doesn't, so a newer backend migrated it: ${unrecognized.join(', ')}`,
    );
  }

  const pending = expected.filter((name) => !found.completed.has(name));
  if (pending.length > 0) {
    return report(
      { ready: false, database: 'ok', migrations: 'pending', pendingMigrations: pending.length, schema: 'unchecked' },
      `${pending.length} migration(s) pending, starting with ${pending[0]}`,
    );
  }

  if (found.missing.length > 0) {
    return report(
      { ready: false, database: 'ok', migrations: 'ok', schema: 'incomplete', missingTables: found.missing.length },
      `every migration has run, but table(s) ${found.missing.join(', ')} are missing (an incomplete restore?)`,
    );
  }

  return report(
    { ready: true, database: 'ok', migrations: 'ok', schema: 'ok' },
    `PostgreSQL answers, all ${expected.length} migrations have run, and the required tables exist`,
  );
}

module.exports = {
  READINESS_TIMEOUT_MS,
  REQUIRED_TABLES,
  checkReadiness,
  closeReadinessPool,
};
