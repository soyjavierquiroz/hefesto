import { createServer } from 'http';
import app from './app.js';
import logger from './utils/logger.js';
import config from './config/index.js';
import dispatcher from './services/dispatcher.js';

const server = createServer(app);

server.listen(config.port, () => {
  logger.info({
    msg: 'Hefesto server started',
    port: config.port,
    env: config.env
  });
  // Inicia el loop del dispatcher (DRIP)
  dispatcher.start();
});

// Graceful shutdown básico
const shutdown = (signal) => {
  return () => {
    logger.warn({ msg: `Received ${signal}, shutting down...` });
    dispatcher.stop();
    server.close(() => {
      logger.info({ msg: 'HTTP server closed' });
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
};

['SIGINT', 'SIGTERM'].forEach(sig => process.on(sig, shutdown(sig)));
