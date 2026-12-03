const express = require('express');
const router = express.Router();
const { checkReadiness } = require('../services/readiness.service');

/**
 * @swagger
 * /ready:
 *   get:
 *     summary: Whether the backend can serve requests that use the database
 *     description: >
 *       For health checks (Docker Compose, deploy scripts). Ready means PostgreSQL answers
 *       within 3 seconds, every migration in this backend has run (with none the backend
 *       doesn't know), and the accounts, devices, events and job_locks tables exist. It only
 *       reads, through its own one-connection pool, and runs one check at a time.
 *       GET / answers even when the database is down; this doesn't.
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Ready
 *         content:
 *           application/json:
 *             example: { ready: true, database: ok, migrations: ok, schema: ok }
 *       503:
 *         description: >
 *           Not ready. database is unavailable (unreachable, refused the login, or didn't answer
 *           in time); or migrations is pending (run them) or unrecognized (the database was
 *           migrated by a newer backend); or schema is incomplete (a required table is missing).
 *           The backend log says why.
 *         content:
 *           application/json:
 *             examples:
 *               databaseUnavailable:
 *                 value: { ready: false, database: unavailable, migrations: unchecked, schema: unchecked }
 *               migrationsPending:
 *                 value: { ready: false, database: ok, migrations: pending, pendingMigrations: 3, schema: unchecked }
 *               schemaIncomplete:
 *                 value: { ready: false, database: ok, migrations: ok, schema: incomplete, missingTables: 1 }
 */
router.get('/', (req, res, next) => {
  checkReadiness()
    .then(({ ready, body }) => {
      res.set('Cache-Control', 'no-store');
      res.status(ready ? 200 : 503).json(body);
    })
    .catch(next);
});

module.exports = router;
