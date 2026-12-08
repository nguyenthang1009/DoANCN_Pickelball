const venueService = require('../services/venue.service');
const availabilityService = require('../services/availability.service');

async function availability(req, res) {
  res.json(await availabilityService.getAvailability(req.venue, req.query.date));
}

async function list(req, res) {
  res.json({ venues: await venueService.list() });
}

async function get(req, res) {
  res.json({ venue: req.venue });
}

async function create(req, res) {
  const venue = await venueService.create(req.body || {}, req.user);
  res.status(201).json({ venue });
}

async function update(req, res) {
  const venue = await venueService.update(req.venue.id, req.body || {}, req.user);
  res.json({ venue });
}

async function deleteCheck(req, res) {
  res.json(await venueService.deleteCheck(req.venue.id));
}

async function remove(req, res) {
  res.json(await venueService.remove(req.venue.id, req.body || {}, req.user));
}

async function restore(req, res) {
  res.json({ venue: await venueService.restore(req.venue.id, req.user) });
}

module.exports = { list, get, create, update, availability, deleteCheck, remove, restore };
