const path = require('node:path');

function isPropagationTitlesEnabled(value = process.env.PROPAGATION_TITLES_ENABLED) {
  return value === 'true';
}

function getPublicAppConfig(propagationTitlesEnabled) {
  return { propagationTitlesEnabled };
}

function createPropagationTitlesPageGate(enabled) {
  return (req, res, next) => {
    const pathname = path.posix.normalize(decodeURIComponent(req.path));
    if (!enabled && /^\/propagation-titles\.html\/?$/i.test(pathname)) {
      return res.sendStatus(404);
    }
    return next();
  };
}

module.exports = {
  createPropagationTitlesPageGate,
  getPublicAppConfig,
  isPropagationTitlesEnabled
};
