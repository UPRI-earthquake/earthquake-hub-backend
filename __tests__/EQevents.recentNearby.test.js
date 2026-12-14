const request = require('supertest');
const { responseCodes } = require('../src/controllers/responseCodes');
const EventsRepo = require('../src/repositories/events.repo');
const app = require('../src/app');

jest.mock('../src/repositories/events.repo', () => ({
  listNearbyCandidates: jest.fn(),
  findByPublicID: jest.fn(),
}));

describe('GET /eq-events/recent-nearby', () => {
  const now = Date.parse('2026-04-02T02:00:00.000Z');
  const candidate = (publicID, ageMinutes, fields = {}) => ({
    publicID,
    OT: new Date(now - ageMinutes * 60_000),
    latitude_value: 0,
    longitude_value: 179.9,
    magnitude_value: 3,
    ...fields,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(now);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('returns the highest-scoring event in the details format across the antimeridian', async () => {
    const winner = candidate('closer', 15, { longitude_value: -179.9 });
    const details = { ...winner, place: 'Stored place', onlineStations: ['R3B2D'] };
    EventsRepo.listNearbyCandidates.mockResolvedValue([
      candidate('newer-but-further', 5, { longitude_value: 178, magnitude_value: 4 }),
      winner,
    ]);
    EventsRepo.findByPublicID.mockResolvedValue(details);

    const res = await request(app).get('/eq-events/recent-nearby').query({ lat: 0, long: 179.9 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: responseCodes.GENERIC_SUCCESS,
      message: 'EQ event acquired successfully',
      payload: { ...details, OT: details.OT.toISOString() },
    });
    expect(EventsRepo.listNearbyCandidates).toHaveBeenCalledWith(new Date(now - 120 * 60_000), new Date(now), 2.5);
    expect(EventsRepo.findByPublicID).toHaveBeenCalledTimes(1);
    expect(EventsRepo.findByPublicID).toHaveBeenCalledWith(winner.publicID);
  });

  test('returns 200 with a null payload when every candidate falls outside the eligibility limits', async () => {
    EventsRepo.listNearbyCandidates.mockResolvedValue([
      candidate('too-far', 2, { latitude_value: 3 }),
    ]);

    const res = await request(app).get('/eq-events/recent-nearby').query({ lat: 0, long: 179.9 });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: responseCodes.GENERIC_SUCCESS, payload: null });
    expect(EventsRepo.findByPublicID).not.toHaveBeenCalled();
  });

  test.each([{ lat: 0 }, { lat: 'north', long: 0 }, { lat: 91, long: 0 }, { lat: 0, long: 181 }])(
    'returns 400 for invalid coordinates %j',
    async (query) => {
      const res = await request(app).get('/eq-events/recent-nearby').query(query);

      expect(res.status).toBe(400);
      expect(EventsRepo.listNearbyCandidates).not.toHaveBeenCalled();
      expect(EventsRepo.findByPublicID).not.toHaveBeenCalled();
    },
  );
});
