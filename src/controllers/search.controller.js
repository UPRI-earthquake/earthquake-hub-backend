const Joi = require('joi');
const { responseCodes } = require('./responseCodes');
const { toPlaceSummaryResponse } = require('./placeResponse');
const PlacesService = require('../services/places.service');

const searchQuerySchema = Joi.object({
  category: Joi.string().valid('all', 'places').required(),
  keyword: Joi.string().trim().allow('').default(''),
  limit: Joi.number().integer().min(0).default(10),
  offset: Joi.number().integer().min(0).default(0),
});

exports.search = async (req, res, next) => {
  const { error, value } = searchQuerySchema.validate(req.query);
  if (error) {
    res.message = error.message;
    return res.status(400).json({
      status: responseCodes.VALIDATION_ERROR,
      message: res.message,
      payload: { places: [] },
    });
  }

  try {
    let { keyword, limit, offset } = value;

    // Limit keyword to max 50 characters via truncation
    keyword = keyword.trim().slice(0, 50);
    

    const places = await PlacesService.searchPlaces(keyword, limit, offset);

    res.message = 'Search completed successfully';
    return res.json({
      status: responseCodes.GENERIC_SUCCESS,
      message: res.message,
      payload: { places: places.map(toPlaceSummaryResponse) },
    });
  } catch (error) {
    return next(error);
  }
};
