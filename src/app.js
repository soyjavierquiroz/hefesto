import express from 'express';
import pinoHttp from 'pino-http';
import routes from './routes/index.js';
import config from './config/index.js';
import logger from './utils/logger.js';
import notFound from './middleware/notFound.js';
import errorHandler from './middleware/errorHandler.js';

const app = express();

// Logging por request
app.use(pinoHttp({ logger }));

// JSON body parser (1MB)
app.use(express.json({ limit: '1mb' }));

// Rutas (montadas una sola vez)
app.use(routes);

// 404 y errores
app.use(notFound);
app.use(errorHandler);

// Salud mínima para proxies/load balancers (redundante a /health)
app.get('/__alive', (_req, res) => res.status(200).send('ok'));

export default app;
