function toPlaceSummaryResponse(place) {
  return {
    id: place.id,
    scope: place.scope,
    psgc_code: place.psgcCode,
    name: place.name,
    alt_name: place.altName,
    parents: place.parents,
  };
}

function toPlaceResponse(place) {
  return {
    ...toPlaceSummaryResponse(place),
    geometry: place.geometry,
  };
}

module.exports = { toPlaceResponse, toPlaceSummaryResponse };
