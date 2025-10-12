import mysql from 'mysql2/promise';
import config from '../config/index.js';
import logger from '../utils/logger.js';

const pool = mysql.createPool({
  host: config.mysql.host,
  port: config.mysql.port,
  user: config.mysql.user,
  password: config.mysql.password,
  database: config.mysql.database,
  connectionLimit: config.mysql.connectionLimit,
  enableKeepAlive: config.mysql.enableKeepAlive,
  charset: 'utf8mb4_unicode_ci'
});

// Probar conexión al cargar
(async () => {
  try {
    const conn = await pool.getConnection();
    await conn.ping();
    conn.release();
    logger.info({ msg: 'MySQL pool ready', host: config.mysql.host, db: config.mysql.database });
  } catch (e) {
    logger.error({ msg: 'MySQL connection failed at startup', error: e.message });
  }
})();

export default pool;
