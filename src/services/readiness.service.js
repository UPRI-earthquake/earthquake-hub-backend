// Readiness: can this backend serve requests that use the database? GET /ready reports it.
// Ready means PostgreSQL answers, and the migrations it has run are exactly the ones in this
// backend's src/db/migrations: none pending, none the backend doesn't know.
//
// The check only reads. Knex's own migrate.list() isn't used because it creates the
// knex_migrations tables when they're missing, which would race the migrate service.
const fs = require('fs');
const knexConfig = require('../db/knexfile');
const logger = require('../middlewares/logger.middleware');

// A database that accepts the connection but doesn't answer counts as unavailable after this long.
// Keep it below the Compose health check's timeout.
const READINESS_TIMEOUT_MS = 3000;

// PostgreSQL's code for "relation does not exist": the migrations have never run
const UNDEFINED_TABLE = '42P01';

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

// Never throws. `body` is what GET /ready sends; it names no hosts, users or errors, because
// the endpoint is public. The reason goes to the log.
async function checkReadiness(db, { timeoutMs = READINESS_TIMEOUT_MS } = {}) {
  let completed;
  try {
    completed = await withTimeout(completedMigrations(db), timeoutMs);
  } catch (err) {
    return report(
      { ready: false, database: 'unavailable', migrations: 'unchecked' },
      `PostgreSQL unavailable (${err.message})`,
    );
  }

  let expected;
  try {
    expected = expectedMigrations();
  } catch (err) {
    return report(
      { ready: false, database: 'ok', migrations: 'unchecked' },
      `can't read the migration files (${err.message})`,
    );
  }

  const known = new Set(expected);
  const unrecognized = [...completed].filter((name) => !known.has(name));
  if (unrecognized.length > 0) {
    return report(
      { ready: false, database: 'ok', migrations: 'unrecognized', unrecognizedMigrations: unrecognized.length },
      `the database has migrations this backend doesn't, so a newer backend migrated it: ${unrecognized.join(', ')}`,
    );
  }

  const pending = expected.filter((name) => !completed.has(name));
  if (pending.length > 0) {
    return report(
      { ready: false, database: 'ok', migrations: 'pending', pendingMigrations: pending.length },
      `${pending.length} migration(s) pending, starting with ${pending[0]}`,
    );
  }

  return report(
    { ready: true, database: 'ok', migrations: 'ok' },
    `PostgreSQL answers and all ${expected.length} migrations have run`,
  );
}

module.exports = {
  READINESS_TIMEOUT_MS,
  checkReadiness,
};
