const toPlaceSummary = (row) => ({
  id: row.id,
  psgcCode: row.psgc_code,
  name: row.name,
  altName: row.alt_name,
  scope: row.scope,
  parents: {
    ...(row.muncity_name != null && { muncity: row.muncity_name }),
    ...(row.province_name != null && { province: row.province_name }),
    ...(row.region_name != null && { region: row.region_name }),
  },
});

const toPlace = (row) => (!row ? null : {
  ...toPlaceSummary(row),
  psgcId: row.psgc_id,
  muncityId: row.muncity_id,
  provinceId: row.province_id,
  regionId: row.region_id,
  source: row.source,
  geometry: row.geometry,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

// `db` is a Knex instance.
const createPlacesRepo = (db) => {
  const selectPlaces = () => db('places as place')
    .leftJoin('places as muncity', 'muncity.id', 'place.muncity_id')
    .leftJoin('places as province', 'province.id', 'place.province_id')
    .leftJoin('places as region', 'region.id', 'place.region_id')
    .select(
      'place.id',
      'place.psgc_code',
      'place.name',
      'place.alt_name',
      'place.scope',
      'muncity.name as muncity_name',
      'province.name as province_name',
      'region.name as region_name',
    );

  async function findById(id) {
    if (typeof id !== 'string') return null;

    const row = await selectPlaces()
      .select(
        'place.psgc_id',
        'place.muncity_id',
        'place.province_id',
        'place.region_id',
        'place.source',
        'place.geometry',
        'place.created_at',
        'place.updated_at',
      )
      .where('place.id', id)
      .first();
    return toPlace(row);
  }

  async function searchByName(tokens, { limit, offset = 0 } = {}) {
    const patterns = db.raw(`
      SELECT '%' || unaccent(normalize(token)) || '%' AS pattern
      FROM unnest(?::text[]) AS search(token)
    `, [tokens]);
    // Require a match on the place itself, then reject any token with no match.
    const query = selectPlaces()
      .with('search_patterns', patterns)
      .whereRaw(`(
        unaccent(normalize(place.name)) ILIKE ANY (SELECT pattern FROM search_patterns)
        OR unaccent(normalize(place.alt_name)) ILIKE ANY (SELECT pattern FROM search_patterns)
      )`)
      .whereRaw(`
        NOT EXISTS (
          SELECT 1
          FROM search_patterns AS token
          WHERE (
            unaccent(normalize(place.name)) ILIKE token.pattern
            OR unaccent(normalize(place.alt_name)) ILIKE token.pattern
            OR unaccent(normalize(muncity.name)) ILIKE token.pattern
            OR unaccent(normalize(province.name)) ILIKE token.pattern
            OR unaccent(normalize(region.name)) ILIKE token.pattern
          ) IS NOT TRUE
        )
      `)
      .orderBy(['place.name', 'place.id']);

    if (limit !== undefined) query.limit(limit);
    if (offset > 0) query.offset(offset);

    return (await query).map(toPlaceSummary);
  }

  return { findById, searchByName };
};

module.exports = { createPlacesRepo };
