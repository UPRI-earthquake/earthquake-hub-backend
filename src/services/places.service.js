const PlacesRepo = require('../repositories/places.repo');

async function searchPlaces(keyword, limit, offset = 0) {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
    throw new RangeError('limit must be a non-negative safe integer');
  }
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError('offset must be a non-negative safe integer');
  }

  const tokens = typeof keyword === 'string'
    ? keyword.normalize('NFC').match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)
    : null;
  if (!tokens || limit === 0) return [];

  return PlacesRepo.searchByName(tokens, { limit, offset });
}

async function getPlaceById(id) {
  return PlacesRepo.findById(id);
}

module.exports = { searchPlaces, getPlaceById };
