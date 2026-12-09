// Data access for places. Services use this module instead of a database client.
module.exports = require('./postgres/places.repo').createPlacesRepo(require('../db/knex').db);
