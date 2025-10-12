import logger from '../utils/logger.js';

export default function errorHandler(err, req, res, _next) {
  logger.error({
    msg: 'Unhandled error',
    error: err?.message,
    stack: err?.stack
  });
  res.status(500).json({ error: 'Internal Server Error' });
}
