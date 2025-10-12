// Scheduler (esqueleto). La lógica de cálculo de due_at vendrá en Paso 5.
import logger from '../utils/logger.js';

class SchedulerService {
  constructor() {
    this.started = false;
  }

  start() {
    if (this.started) return;
    this.started = true;
    logger.info({ msg: 'Scheduler initialized (logic to be implemented in Step 5)' });
  }
}

const scheduler = new SchedulerService();
export default scheduler;
