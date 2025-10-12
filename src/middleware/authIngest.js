import config from '../config/index.js';

export default function authIngest(req, res, next) {
  const header = req.headers['authorization'] || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!config.security.ingestToken) {
    return res.status(500).json({ error: 'INGEST_TOKEN not configured' });
  }
  if (token !== config.security.ingestToken) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}
