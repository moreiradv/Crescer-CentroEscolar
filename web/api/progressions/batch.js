import route from '../[...path].js';

export default function handler(req, res) {
  req.query.path = ['progressions', 'batch'];
  return route(req, res);
}
