function requireLogin(req, res, next) {
  if (req.session.user) return next();
  res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
}

function requireRole(role) {
  return function(req, res, next) {
    if (req.session.user && (req.session.user.role === role || req.session.user.role === 'admin')) {
      return next();
    }
    return res.status(403).send('Forbidden');
  };
}

function injectUser(req, res, next) {
  res.locals.currentUser = req.session.user || null;
  next();
}

module.exports = { requireLogin, requireRole, injectUser };