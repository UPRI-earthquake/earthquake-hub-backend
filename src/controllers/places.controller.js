const { responseCodes } = require('./responseCodes');
const { toPlaceResponse } = require('./placeResponse');
const PlacesService = require('../services/places.service');

exports.getPlaceById = async (req, res, next) => {
  try {
    const place = await PlacesService.getPlaceById(req.params.id);

    if (!place) {
      res.message = 'Place not found';
      return res.status(404).json({
        status: responseCodes.GENERIC_ERROR,
        message: res.message,
        payload: null,
      });
    }

    res.message = 'Place found';
    return res.json({
      status: responseCodes.GENERIC_SUCCESS,
      message: res.message,
      payload: toPlaceResponse(place),
    });
  } catch (error) {
    return next(error);
  }
};
