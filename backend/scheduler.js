'use strict';

const cron = require('node-cron');
const db = require('./database');
const mqttClient = require('./mqttClient');
const backups = require('./backups');

const activeTasks = new Map();
let backupTask = null;
let ioRef = null;

function getTimezone() {
  return process.env.TZ || 'Asia/Kolkata';
}

function isValidCron(expression) {
  return typeof expression === 'string' && cron.validate(expression.trim());
}

/**
 * Registers or refreshes a single cron schedule in memory.
 */
function registerSchedule(schedule) {
  removeScheduleJob(schedule.id);
  if (!schedule || !schedule.enabled) return;

  if (!isValidCron(schedule.cron_expression)) {
    console.warn(`[Scheduler] Skipping invalid cron '${schedule.cron_expression}' for schedule #${schedule.id}`);
    return;
  }

  const task = cron.schedule(
    schedule.cron_expression,
    () => {
      try {
        const relay = db.getRelayById(schedule.relay_id);
        if (!relay) {
          console.warn(`[Scheduler] Relay #${schedule.relay_id} missing for schedule #${schedule.id}`);
          return;
        }

        console.log(`[Scheduler] Executing '${schedule.name}' -> ${relay.mqtt_topic}/POWER${relay.channel} ${schedule.action}`);
        mqttClient.publishRelayCommand(relay.mqtt_topic, relay.channel, schedule.action, 'schedule');
        db.markScheduleRun(schedule.id);

        if (ioRef) {
          ioRef.emit('schedule:executed', {
            scheduleId: schedule.id,
            relayId: relay.id,
            action: schedule.action,
            ranAt: new Date().toISOString(),
          });
        }
      } catch (err) {
        console.error(`[Scheduler] Execution error for schedule #${schedule.id}:`, err.message);
      }
    },
    {
      scheduled: true,
      timezone: getTimezone(),
    }
  );

  activeTasks.set(schedule.id, task);
}

function removeScheduleJob(scheduleId) {
  const existing = activeTasks.get(Number(scheduleId));
  if (existing) {
    existing.stop();
    activeTasks.delete(Number(scheduleId));
  }
}

/**
 * Loads all enabled schedules from SQLite on server startup.
 */
function initScheduler(io) {
  ioRef = io;
  stopAllSchedules();

  const schedules = db.getSchedules();
  let activeCount = 0;
  for (const s of schedules) {
    if (s.enabled) {
      registerSchedule(s);
      activeCount += 1;
    }
  }
  console.log(`[Scheduler] Loaded ${activeCount} active cron job(s) (TZ: ${getTimezone()})`);

  // Weekly automatic Tasmota .dmp config backup (default: Sundays at 03:00 AM)
  const backupExpr = process.env.AUTO_BACKUP_CRON || '0 3 * * 0';
  if (isValidCron(backupExpr)) {
    backupTask = cron.schedule(
      backupExpr,
      async () => {
        console.log('[Scheduler] Running automatic weekly Tasmota backup...');
        const summary = await backups.backupAllBoards();
        console.log(`[Scheduler] Auto-backup complete: ${summary.succeeded}/${summary.total} succeeded.`);
      },
      { scheduled: true, timezone: getTimezone() }
    );
  }
}

function stopAllSchedules() {
  for (const task of activeTasks.values()) {
    task.stop();
  }
  activeTasks.clear();
  if (backupTask) {
    backupTask.stop();
    backupTask = null;
  }
}

function getActiveJobCount() {
  return activeTasks.size;
}

module.exports = {
  initScheduler,
  registerSchedule,
  removeScheduleJob,
  stopAllSchedules,
  isValidCron,
  getActiveJobCount,
};
