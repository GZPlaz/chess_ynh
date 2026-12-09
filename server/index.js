import { createApp } from './app.js';

const port = parseInt(process.env.PORT || '3000', 10);
const host = process.env.HOST || '127.0.0.1';
const dbPath = process.env.DB_PATH || 'data/rookery.db';
const trustProxy = process.env.TRUST_PROXY === '1';

const { server } = createApp({
  dbPath,
  trustProxy,
  ownerName: process.env.OWNER_USERNAME || null,
  log: (level, ...args) => console[level === 'error' ? 'error' : 'log'](new Date().toISOString(), ...args),
});

server.listen(port, host, () => {
  console.log(`Rookery is running on http://${host}:${port} (database: ${dbPath})`);
});

function shutdown() {
  server.closeAllStreams();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
