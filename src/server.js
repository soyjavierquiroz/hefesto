// src/server.js
import { createServer } from 'http';
import app from './app.js';
import logger from './utils/logger.js';
import config from './config/index.js';
import dispatcher from './services/dispatcher.js';
import scheduler from './services/scheduler.js'; // <-- añadimos el watcher

// Asegura que el pool se inicializa (si ya se importa en otro sitio, no pasa nada)
import './db/pool.js';

const server = createServer(app);

server.listen(config.port, () => {
  logger.info({
    msg: 'Hefesto server started',
    port: config.port,
    env: config.env
  });
  // Inicia el loop del dispatcher (envíos)
  dispatcher.start();
  // Inicia el watcher de silencio (crea secuencia 1d/3d/7d)
  scheduler.start();
});

// Graceful shutdown básico
const shutdown = (signal) => {
  return () => {
    logger.warn({ msg: `Received ${signal}, shutting down...` });
    try { dispatcher.stop(); } catch {}
    try { scheduler.stop(); } catch {}
    server.close(() => {
      logger.info({ msg: 'HTTP server closed' });
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
};

['SIGINT', 'SIGTERM'].forEach(sig => process.on(sig, shutdown(sig)));
