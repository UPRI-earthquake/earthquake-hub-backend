// GET /ready against a real PostgreSQL: 200 only when the database answers and every migration has
// run. Each test loads its own copy of the app, so its connection pool uses that test's PG_* settings.
const net = require('net');
const knex = require('knex');
const request = require('supertest');
const knexConfig = require('../src/db/knexfile');
const { startPostgres, PG_STARTUP_TIMEOUT_MS } = require('./fixtures/postgres.fixture');
const { READINESS_TIMEOUT_MS } = require('../src/services/readiness.service');

const READY = { ready: true, database: 'ok', migrations: 'ok' };
const UNAVAILABLE = { ready: false, database: 'unavailable', migrations: 'unchecked' };

// Forwards TCP to PostgreSQL. stop() closes every connection and the port, like a database that went
// down; start() again on the same port brings it back.
const tcpProxy = (target) => {
  let server;
  const sockets = new Set();
  const track = (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  };
  return {
    start: (port = 0) => new Promise((resolve, reject) => {
      server = net.createServer((client) => {
        const upstream = net.connect(target.port, target.host);
        track(client);
        track(upstream);
        client.pipe(upstream).pipe(client);
      });
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve(server.address().port));
    }),
    stop: () => new Promise((resolve) => {
      sockets.forEach((socket) => socket.destroy());
      if (server) server.close(() => resolve());
      else resolve();
      server = null;
    }),
  };
};

// Accepts connections and never answers, like a database that hangs
const silentServer = async () => {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    stop: () => new Promise((resolve) => {
      sockets.forEach((socket) => socket.destroy());
      server.close(() => resolve());
    }),
  };
};

describe('GET /ready', () => {
  let pg;
  let loaded = [];
  let cleanups = [];

  // A fresh copy of the app (and its connection pool and logger) reading these PG_* settings
  const loadApp = (env) => {
    Object.assign(process.env, pg.env, env);
    let copy;
    jest.isolateModules(() => {
      copy = {
        app: require('../src/app'),
        db: require('../src/db/knex').db,
        logger: require('../src/middlewares/logger.middleware'),
      };
    });
    jest.spyOn(copy.logger, 'info').mockImplementation(() => {});
    jest.spyOn(copy.logger, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {}); // Knex's own connection warnings
    loaded.push(copy);
    return copy;
  };

  const connectTo = (database) => {
    const db = knex({ ...knexConfig, connection: { ...pgConnection(), database } });
    cleanups.push(() => db.destroy());
    return db;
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
    return connectTo(name);
  };

  beforeAll(async () => {
    pg = await startPostgres();
  }, PG_STARTUP_TIMEOUT_MS);

  afterEach(async () => {
    // Cleanups first: they close the fake servers, so pools waiting on them can be destroyed
    for (const cleanup of cleanups.reverse()) await cleanup();
    for (const { db } of loaded) await db.destroy();
    cleanups = [];
    loaded = [];
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    if (pg) await pg.stop();
  });

  test('is ready when PostgreSQL answers and every migration has run', async () => {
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
    expect(empty.body).toMatchObject({ ready: false, database: 'ok', migrations: 'pending' });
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
    expect(res.body).toEqual({ ready: false, database: 'ok', migrations: 'unrecognized', unrecognizedMigrations: 1 });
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
    const proxy = tcpProxy({ host: pg.env.PG_HOST, port: Number(pg.env.PG_PORT) });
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

  test(`a database that never answers is not ready within ${READINESS_TIMEOUT_MS} ms`, async () => {
    const silent = await silentServer();
    cleanups.push(() => silent.stop());
    const { app } = loadApp({ PG_HOST: '127.0.0.1', PG_PORT: String(silent.port) });

    const started = Date.now();
    const res = await request(app).get('/ready');
    const elapsed = Date.now() - started;

    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(elapsed).toBeGreaterThanOrEqual(READINESS_TIMEOUT_MS - 50);
    expect(elapsed).toBeLessThan(READINESS_TIMEOUT_MS + 2000);
  });
});
