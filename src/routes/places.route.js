const express = require('express');
const PlacesController = require('../controllers/places.controller');

const router = express.Router();

/**
 * @swagger
 * components:
 *   schemas:
 *     PlaceSummary:
 *       type: object
 *       required: [id, scope, psgc_code, name, alt_name, parents]
 *       properties:
 *         id:
 *           type: string
 *           maxLength: 15
 *         scope:
 *           type: string
 *           enum: [barangay, district, muncity, province, region]
 *         psgc_code:
 *           type: string
 *           maxLength: 15
 *         name:
 *           type: string
 *           maxLength: 100
 *         alt_name:
 *           type: string
 *           maxLength: 100
 *           nullable: true
 *         parents:
 *           type: object
 *           properties:
 *             muncity:
 *               type: string
 *               description: Name of the place referenced by muncity_id.
 *             province:
 *               type: string
 *               description: Name of the place referenced by province_id.
 *             region:
 *               type: string
 *               description: Name of the place referenced by region_id.
 *     Place:
 *       allOf:
 *         - $ref: '#/components/schemas/PlaceSummary'
 *         - type: object
 *           required: [geometry]
 *           properties:
 *             geometry:
 *               $ref: '#/components/schemas/PlaceGeometry'
 *     PlacePolygonCoordinates:
 *       type: array
 *       items:
 *         type: array
 *         items:
 *           type: array
 *           minItems: 2
 *           maxItems: 2
 *           items:
 *             type: number
 *     PlaceGeometry:
 *       description: GeoJSON geometry when available.
 *       oneOf:
 *         - type: object
 *           required: [type, coordinates]
 *           properties:
 *             type:
 *               type: string
 *               enum: [Polygon]
 *             coordinates:
 *               $ref: '#/components/schemas/PlacePolygonCoordinates'
 *         - type: object
 *           required: [type, coordinates]
 *           properties:
 *             type:
 *               type: string
 *               enum: [MultiPolygon]
 *             coordinates:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/PlacePolygonCoordinates'
 *         - type: object
 *           nullable: true
 *           enum: [null]
 * /places/{id}:
 *   get:
 *     summary: Get a place by ID
 *     tags: [Places]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: The string ID of the place.
 *         schema:
 *           type: string
 *           maxLength: 15
 *     responses:
 *       200:
 *         description: The matching place.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [status, message, payload]
 *               properties:
 *                 status:
 *                   type: number
 *                 message:
 *                   type: string
 *                 payload:
 *                   $ref: '#/components/schemas/Place'
 *       404:
 *         description: No place matches the given ID.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [status, message, payload]
 *               properties:
 *                 status:
 *                   type: number
 *                 message:
 *                   type: string
 *                 payload:
 *                   type: object
 *                   nullable: true
 *                   enum: [null]
 *             example:
 *               status: 100
 *               message: Place not found
 *               payload: null
 */
router.get('/:id', PlacesController.getPlaceById);

module.exports = router;
