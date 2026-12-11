const express = require('express');
const SearchController = require('../controllers/search.controller');

const router = express.Router();

/**
 * @swagger
 * components:
 *   schemas:
 *     SearchResponse:
 *       type: object
 *       required: [status, message, payload]
 *       properties:
 *         status:
 *           type: number
 *         message:
 *           type: string
 *         payload:
 *           type: object
 *           required: [places]
 *           properties:
 *             places:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/PlaceSummary'
 * /search:
 *   get:
 *     summary: Search places by name
 *     tags: [Search]
 *     security: []
 *     parameters:
 *       - in: query
 *         name: category
 *         required: true
 *         description: Both supported categories currently search places.
 *         schema:
 *           type: string
 *           enum: [all, places]
 *         example: places
 *       - in: query
 *         name: keyword
 *         allowEmptyValue: true
 *         description: >-
 *           Split into alphanumeric tokens. Every token must match a substring of the
 *           place name, alternate name, or a parent name, ignoring case and accents. At least one
 *           token must match the place name or alternate name. A keyword with no tokens
 *           returns an empty list.
 *         schema:
 *           type: string
 *         example: Diliman
 *       - in: query
 *         name: limit
 *         description: Maximum number of matching places to return. A limit of 0 returns an empty list.
 *         schema:
 *           type: integer
 *           minimum: 0
 *           default: 10
 *       - in: query
 *         name: offset
 *         description: Number of matching places to skip. Results are ordered by name, then ID.
 *         schema:
 *           type: integer
 *           minimum: 0
 *           default: 0
 *     responses:
 *       200:
 *         description: The requested page of matching places, or an empty list if the page has no results.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SearchResponse'
 *       400:
 *         description: Missing category or invalid query parameters.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SearchResponse'
 *             example:
 *               status: 101
 *               message: '"category" is required'
 *               payload:
 *                 places: []
 */
router.get('/', SearchController.search);

module.exports = router;
