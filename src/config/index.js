import 'dotenv/config';

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const str = (v, d) => (v && String(v).length ? String(v) : d);

const config = {
  env: str(process.env.NODE_ENV, 'development'),
  port: num(process.env.PORT, 8080),

  mysql: {
    host: str(process.env.MYSQL_HOST, '127.0.0.1'),
    port: num(process.env.MYSQL_PORT, 3306),
    user: str(process.env.MYSQL_USER, 'root'),
    password: str(process.env.MYSQL_PASSWORD, ''),
    database: str(process.env.MYSQL_DATABASE, 'wordpress'),
    connectionLimit: num(process.env.MYSQL_CONNECTION_LIMIT, 10),
    enableKeepAlive: true
  },

  security: {
    ingestToken: str(process.env.INGEST_TOKEN, '')
  },

  business: {
    defaultTz: str(process.env.DEFAULT_TZ, 'America/La_Paz'),
    defaultWorkHours: str(process.env.DEFAULT_WORK_HOURS, '08:00-22:00'),
    cadenceHours: str(process.env.SILENCE_CADENCE_HOURS, '4,24,48,168')
      .split(',')
      .map(h => Number(h.trim()))
      .filter(n => Number.isFinite(n) && n > 0),
    userRpm: num(process.env.USER_RPM, 60),
    userDailyCap: num(process.env.USER_DAILY_CAP, 1000)
  },

  webhook: {
    timeoutMs: num(process.env.WEBHOOK_TIMEOUT_MS, 5000)
  },

  loop: {
    tickMs: num(process.env.DISPATCH_TICK_MS, 2000)
  }
};

export default config;
