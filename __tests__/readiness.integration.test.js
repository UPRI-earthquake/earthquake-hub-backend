// GET /ready against a real PostgreSQL: 200 only when the database answers, every migration has run
// and the required tables exist. Each test loads its own copy of the app, so its connection pools use
// that test's PG_* settings.
const net = require('net');
const knex = require('knex');
const request = require('supertest');
const knexConfig = require('../src/db/knexfile');
const { startPostgres, PG_STARTUP_TIMEOUT_MS } = require('./fixtures/postgres.fixture');
const { READINESS_TIMEOUT_MS } = require('../src/services/readiness.service');

const READY = { ready: true, database: 'ok', migrations: 'ok', schema: 'ok' };
const UNAVAILABLE = { ready: false, database: 'unavailable', migrations: 'unchecked', schema: 'unchecked' };
const CONCURRENT_REQUESTS = 20;
// How late a 503 may come after the timeout on a slow CI machine
const MARGIN_MS = 1500;

const waitFor = async (check, what, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

const timed = async (send) => {
  const started = Date.now();
  const res = await send();
  return { res, elapsed: Date.now() - started };
};

// A TCP proxy to PostgreSQL that fails the ways a database does:
//   stop(), then start(port): the port closes, so connections are refused; then it reopens.
//   silence(), then resume(): connections stay open but nothing answers; then it works again.
// It counts the connections open through it, to show how many the backend holds.
const pgProxy = (target) => {
  let server;
  let silent = false;
  let maxOpen = 0;
  const clients = new Set();
  const ignoreErrors = (socket) => socket.on('error', () => {});
  // Read and drop what the backend sends, so its own close still arrives
  const swallow = (client) => {
    client.on('data', () => {});
    client.resume();
  };
  const onConnection = (client) => {
    clients.add(client);
    maxOpen = Math.max(maxOpen, clients.size);
    client.on('close', () => clients.delete(client));
    ignoreErrors(client);
    if (silent) {
      swallow(client);
      return;
    }
    const upstream = net.connect(target.port, target.host);
    ignoreErrors(upstream);
    client.upstream = upstream;
    client.pipe(upstream).pipe(client);
  };
  return {
    start: (port = 0) => new Promise((resolve, reject) => {
      server = net.createServer(onConnection);
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve(server.address().port));
    }),
    stop: () => new Promise((resolve) => {
      clients.forEach((client) => {
        if (client.upstream) client.upstream.destroy();
        client.destroy();
      });
      if (server) server.close(() => resolve());
      else resolve();
      server = null;
    }),
    silence: () => {
      silent = true;
      maxOpen = clients.size;
      clients.forEach((client) => {
        if (client.upstream) {
          client.unpipe(client.upstream);
          client.upstream.unpipe(client);
          client.upstream.destroy();
        }
        swallow(client);
      });
    },
    resume: () => {
      silent = false;
      clients.forEach((client) => client.destroy());
    },
    open: () => clients.size,
    maxOpen: () => maxOpen,
  };
};

describe('GET /ready', () => {
  let pg;
  let loaded = [];
  let cleanups = [];

  // A fresh copy of the app (and its connection pools and logger) reading these PG_* settings
  const loadApp = (env) => {
    Object.assign(process.env, pg.env, env);
    let copy;
    jest.isolateModules(() => {
      copy = {
        app: require('../src/app'),
        db: require('../src/db/knex').db,
        readiness: require('../src/services/readiness.service'),
        logger: require('../src/middlewares/logger.middleware'),
      };
    });
    jest.spyOn(copy.logger, 'info').mockImplementation(() => {});
    jest.spyOn(copy.logger, 'warn').mockImplementation(() => {});
    jest.spyOn(copy.logger, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {}); // Knex's warnings from the app's own pool
    loaded.push(copy);
    return copy;
  };

  const pgConnection = () => ({
    host: pg.env.PG_HOST,
    port: Number(pg.env.PG_PORT),
    user: pg.env.PG_USER,
    password: pg.env.PG_PASSWORD,
    database: pg.env.PG_DATABASE,
  });
  const createDatabase = async (name) => {
    await pg.db.raw('CREATE DATABASE ??', [name]);
    const db = knex({ ...knexConfig, connection: { ...pgConnection(), database: name } });
    cleanups.push(() => db.destroy());
    return db;
  };
  // The readiness pool's sessions. A new connection first runs `select version()`, so "active" alone
  // can be that query; waitingOnLock is the readiness query itself, blocked by a test's lock.
  const readinessSessions = async () => {
    const { rows: [row] } = await pg.db.raw(`
      SELECT count(*)::int AS connections,
             count(*) FILTER (WHERE state = 'active')::int AS active,
             count(*) FILTER (WHERE state = 'active' AND wait_event_type = 'Lock')::int AS "waitingOnLock"
      FROM pg_stat_activity WHERE application_name = 'ehub-readiness'`);
    return row;
  };
  const readyTimes = (app, count) => Promise.all(
    Array.from({ length: count }, () => timed(() => request(app).get('/ready'))),
  );

  beforeAll(async () => {
    pg = await startPostgres();
  }, PG_STARTUP_TIMEOUT_MS);

  afterEach(async () => {
    // Cleanups first: they close the proxies, so pools waiting on them can be destroyed
    for (const cleanup of cleanups.reverse()) await cleanup();
    for (const { readiness, db } of loaded) {
      await readiness.closeReadinessPool();
      await db.destroy();
    }
    cleanups = [];
    loaded = [];
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    if (pg) await pg.stop();
  });

  test('is ready when PostgreSQL answers, every migration has run and the required tables exist', async () => {
    const { app, logger } = loadApp();

    const res = await request(app).get('/ready');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(READY);
    expect(res.headers['cache-control']).toBe('no-store');
    // Not logged as a request: Docker calls it every few seconds
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('request to /ready'), expect.anything());
  });

  test('an empty database is not ready, the check creates nothing, and it is ready once migrated', async () => {
    const db = await createDatabase('readiness_empty');
    const { app } = loadApp({ PG_DATABASE: 'readiness_empty' });

    const empty = await request(app).get('/ready');
    const { rows: [afterCheck] } = await db.raw("SELECT to_regclass('knex_migrations') AS knex_migrations");
    await db.migrate.up();
    const partial = await request(app).get('/ready');
    await db.migrate.latest();
    const migrated = await request(app).get('/ready');

    expect(empty.status).toBe(503);
    expect(empty.body).toMatchObject({ ready: false, database: 'ok', migrations: 'pending', schema: 'unchecked' });
    expect(empty.body.pendingMigrations).toBeGreaterThan(1);
    expect(afterCheck.knex_migrations).toBeNull();
    expect(partial.status).toBe(503);
    expect(partial.body).toMatchObject({ migrations: 'pending', pendingMigrations: empty.body.pendingMigrations - 1 });
    expect(migrated.status).toBe(200);
    expect(migrated.body).toEqual(READY);
  });

  test('a database migrated by a newer backend is not ready', async () => {
    const db = await createDatabase('readiness_newer');
    await db.migrate.latest();
    await db('knex_migrations').insert({ name: '29991231000000_from_a_newer_backend.js', batch: 99, migration_time: new Date() });
    const { app } = loadApp({ PG_DATABASE: 'readiness_newer' });

    const res = await request(app).get('/ready');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      ready: false, database: 'ok', migrations: 'unrecognized', unrecognizedMigrations: 1, schema: 'unchecked',
    });
  });

  test('a required table missing after every migration has run (an incomplete restore) is not ready', async () => {
    const db = await createDatabase('readiness_missing_table');
    await db.migrate.latest();
    await db.schema.dropTable('job_locks');
    const { app, logger } = loadApp({ PG_DATABASE: 'readiness_missing_table' });

    const res = await request(app).get('/ready');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ ready: false, database: 'ok', migrations: 'ok', schema: 'incomplete', missingTables: 1 });
    expect(JSON.stringify(res.body)).not.toContain('job_locks');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('table(s) job_locks are missing'), expect.anything());
  });

  test('wrong credentials: not ready, and the response does not say why', async () => {
    const { app, logger } = loadApp({ PG_PASSWORD: 'not-the-password' });

    const res = await request(app).get('/ready');

    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(JSON.stringify(res.body)).not.toMatch(/password|authentication/i);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/^Not ready: PostgreSQL unavailable \(.*password authentication failed/), expect.anything());
  });

  test('PostgreSQL going down and coming back: not ready, then ready again, logging each change once', async () => {
    const proxy = pgProxy({ host: pg.env.PG_HOST, port: Number(pg.env.PG_PORT) });
    cleanups.push(() => proxy.stop());
    const port = await proxy.start();
    const { app, logger } = loadApp({ PG_HOST: '127.0.0.1', PG_PORT: String(port) });

    const up = await request(app).get('/ready');
    await proxy.stop();
    const down = await request(app).get('/ready');
    const stillDown = await request(app).get('/ready');
    await proxy.start(port);
    const back = await request(app).get('/ready');

    expect(up.status).toBe(200);
    expect(down.status).toBe(503);
    expect(down.body).toEqual(UNAVAILABLE);
    expect(stillDown.status).toBe(503);
    expect(back.status).toBe(200);
    expect(back.body).toEqual(READY);
    const readinessLogs = [...logger.info.mock.calls, ...logger.warn.mock.calls]
      .filter(([, meta]) => meta && meta.label === 'readiness');
    expect(readinessLogs).toHaveLength(3); // ready, not ready, ready
  });

  test('a slow readiness query under concurrent requests: one connection, cancelled in time, API requests unaffected', async () => {
    const { app } = loadApp();
    // Hold a lock that makes the readiness query wait, like a database that has slowed down
    const lock = await pg.db.transaction();
    await lock.raw('LOCK TABLE knex_migrations IN ACCESS EXCLUSIVE MODE');
    cleanups.push(() => (lock.isCompleted() ? null : lock.rollback()));

    const checks = readyTimes(app, CONCURRENT_REQUESTS);
    // Assert on the same sample that showed the query waiting: a second look could fall between queries
    let during;
    await waitFor(async () => {
      during = await readinessSessions();
      return during.waitingOnLock > 0;
    }, 'the readiness query to wait on the lock');
    const api = await Promise.all(Array.from({ length: 5 }, () => timed(() => request(app).get('/device/all'))));
    const results = await checks;
    await waitFor(async () => (await readinessSessions()).waitingOnLock === 0, 'the readiness query to be cancelled', 2000);
    await lock.rollback();
    const after = await request(app).get('/ready');
    const apiAfter = await request(app).get('/device/all');

    expect(during).toEqual({ connections: 1, active: 1, waitingOnLock: 1 });
    // The app's own pool is untouched: API requests answer while the readiness query waits
    api.forEach(({ res, elapsed }) => {
      expect(res.status).toBe(200);
      expect(elapsed).toBeLessThan(READINESS_TIMEOUT_MS);
    });
    results.forEach(({ res, elapsed }) => {
      expect(res.status).toBe(503);
      expect(res.body).toEqual(UNAVAILABLE);
      expect(elapsed).toBeLessThan(READINESS_TIMEOUT_MS + MARGIN_MS);
    });
    expect(after.status).toBe(200);
    expect(after.body).toEqual(READY);
    expect(apiAfter.status).toBe(200);
  });

  test('a database that stops answering, under concurrent requests: at most one connection, then readiness and API requests recover', async () => {
    const proxy = pgProxy({ host: pg.env.PG_HOST, port: Number(pg.env.PG_PORT) });
    cleanups.push(() => proxy.stop());
    const port = await proxy.start();
    const { app } = loadApp({ PG_HOST: '127.0.0.1', PG_PORT: String(port) });
    expect((await request(app).get('/ready')).status).toBe(200);

    proxy.silence();
    // First the open connection stops answering (query timeout), then new ones never get past
    // connecting (connection timeout)
    const queryTimeouts = await readyTimes(app, CONCURRENT_REQUESTS);
    await waitFor(() => proxy.open() === 0, 'the stuck connection to be closed');
    const connectTimeouts = await readyTimes(app, CONCURRENT_REQUESTS);
    const maxOpenWhileSilent = proxy.maxOpen();
    proxy.resume();
    const ready = await request(app).get('/ready');
    const api = await request(app).get('/device/all');

    [...queryTimeouts, ...connectTimeouts].forEach(({ res, elapsed }) => {
      expect(res.status).toBe(503);
      expect(res.body).toEqual(UNAVAILABLE);
      expect(elapsed).toBeLessThan(READINESS_TIMEOUT_MS + MARGIN_MS);
    });
    expect(maxOpenWhileSilent).toBe(1);
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual(READY);
    expect(api.status).toBe(200);
  });
});
