import pkg from '../../package.json' with { type: 'json' };

export function health(_req, res) {
  res.json({
    status: 'ok',
    service: 'hefesto',
    version: pkg.version,
    time: new Date().toISOString(),
    env: process.env.NODE_ENV || 'development'
  });
}
