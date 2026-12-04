'use strict';

require('dotenv').config();

const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { Server } = require('socket.io');

const db = require('./database');
const mqttClient = require('./mqttClient');
const scheduler = require('./scheduler');
const watchdog = require('./watchdog');
const apiRoutes = require('./routes/api');

const PORT = Number(process.env.PORT) || 3000;
const FRONTEND_DIR = path.resolve(__dirname, '../frontend');

// Warn clearly if API_KEY is missing or left at example placeholder
if (!process.env.API_KEY || process.env.API_KEY.startsWith('ReplaceWithRandom')) {
  console.warn('[SECURITY WARN] API_KEY is missing or using a placeholder! Set a strong random key immediately.');
}

// 1. Initialize SQLite Database & Seed initial 5 boards if empty
db.initDatabase();

// 2. Setup Express App & HTTP Server
const app = express();
app.set('trust proxy', 1); // Respect X-Forwarded-For behind Cloudflare Tunnel & Traefik
const server = http.createServer(app);

const corsOrigin = process.env.CORS_ORIGIN || '*';
const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
  },
});

app.set('io', io);

// Security headers with strict CSP blocking inline script injection
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        imgSrc: ["'self'", 'data:'],
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);
app.use(cors({ origin: corsOrigin }));
app.use(express.json({ limit: '1mb' }));

// 3. Authenticate Socket.IO connections with the same API_KEY (handshake auth only)
io.use((socket, next) => {
  const configuredKey = process.env.API_KEY;
  const providedKey = socket.handshake.auth?.apiKey;
  if (!configuredKey || !apiRoutes.safeCompareKeys(providedKey, configuredKey)) {
    return next(new Error('Unauthorized Socket.IO connection'));
  }
  return next();
});

io.on('connection', (socket) => {
  socket.emit('init:state', {
    mqttConnected: mqttClient.isMqttConnected(),
    boards: db.getAllBoardsWithRelays(),
  });
});

// 4. Mount REST API & Frontend Static Files
app.use('/api', apiRoutes);
app.use(express.static(FRONTEND_DIR));

// Fallback to index.html for browser navigation routes
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return next();
  }
  return res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

// Global error handler
app.use((err, req, res, _next) => {
  console.error('[HTTP Error]', err);
  res.status(500).json({ success: false, error: 'Internal server error' });
});

// 5. Start MQTT Client, Watchdog & Cron Scheduler
watchdog.initWatchdog(io);
mqttClient.initMqtt(io);
scheduler.initScheduler(io);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Hub] Smart Home & Matter Bridge Hub running on http://0.0.0.0:${PORT}`);
});

// 6. Graceful Shutdown
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[Hub] Received ${signal}. Shutting down gracefully...`);

  scheduler.stopAllSchedules();
  watchdog.stopWatchdog();
  await mqttClient.disconnectMqtt();
  io.close();
  server.close(() => {
    db.closeDatabase();
    console.log('[Hub] Shutdown complete.');
    process.exit(0);
  });

  // Force exit if connections hang beyond 5s
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
