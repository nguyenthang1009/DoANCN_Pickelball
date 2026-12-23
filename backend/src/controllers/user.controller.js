const userService = require('../services/user.service');
const userDelete = require('../services/userDelete.service');

async function listUsers(req, res) {
  const { role, venueId, q, active, page, size } = req.query;
  const result = await userService.listUsers({ role, venueId, q, active, page, size });
  res.json(Array.isArray(result) ? { users: result } : result);
}

async function createInternalUser(req, res) {
  const { user, tempPassword } = await userService.createInternalUser(req.body || {}, req.user);
  // Mật khẩu tạm chỉ trả về một lần để Admin giao cho nhân viên
  res.status(201).json({ user, tempPassword });
}

async function listVenueStaff(req, res) {
  const venueId = Number(req.params.venueId);
  const users = (await userService.listUsers({ venueId })).filter((u) => u.role === 'MANAGER' || u.role === 'STAFF');
  res.json({ venueId, users });
}

async function setActive(req, res) {
  res.json({ user: await userService.setActive(Number(req.params.id), (req.body || {}).isActive, req.user) });
}

async function listAllVenues(req, res) {
  res.json({ venues: await require('../services/venue.service').list({ includeInactive: true, includeDeleted: req.query.includeDeleted === 'true' }) });
}

async function updateProfile(req, res) {
  res.json({ user: await userService.updateProfile(Number(req.params.id), req.body || {}, req.user) });
}

async function resetPassword(req, res) {
  // Mật khẩu tạm chỉ trả về một lần
  res.json(await userService.resetPassword(Number(req.params.id), req.user));
}

async function deleteCheck(req, res) {
  res.json(await userDelete.deleteCheck(Number(req.params.id), req.user));
}

async function remove(req, res) {
  res.json(await userDelete.remove(Number(req.params.id), req.body || {}, req.user));
}

module.exports = { deleteCheck, remove, listUsers, createInternalUser, listVenueStaff, setActive, listAllVenues, updateProfile, resetPassword };
