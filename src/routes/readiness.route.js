const express = require('express');
const router = express.Router();
const { db } = require('../db/knex');
const { checkReadiness } = require('../services/readiness.service');

/**
 * @swagger
 * /ready:
 *   get:
 *     summary: Whether the backend can serve requests that use the database
 *     description: >
 *       For health checks (Docker Compose, deploy scripts). Ready means PostgreSQL answers
 *       within 3 seconds and every migration in this backend has run, with none the backend
 *       doesn't know. It only reads. GET / answers even when the database is down; this doesn't.
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Ready
 *         content:
 *           application/json:
 *             example: { ready: true, database: ok, migrations: ok }
 *       503:
 *         description: >
 *           Not ready. database is unavailable (unreachable, refused the login, or didn't answer
 *           in time), or migrations is pending (run them) or unrecognized (the database was
 *           migrated by a newer backend). The backend log says why.
 *         content:
 *           application/json:
 *             examples:
 *               databaseUnavailable:
 *                 value: { ready: false, database: unavailable, migrations: unchecked }
 *               migrationsPending:
 *                 value: { ready: false, database: ok, migrations: pending, pendingMigrations: 3 }
 */
router.get('/', (req, res, next) => {
  checkReadiness(db)
    .then(({ ready, body }) => {
      res.set('Cache-Control', 'no-store');
      res.status(ready ? 200 : 503).json(body);
    })
    .catch(next);
});

module.exports = router;
