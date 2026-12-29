import { configuration } from './config.mjs';
import { createApplication } from './app.mjs';
import { ConfigError } from './config.mjs';

process.umask(0o027);

function log(name, fields = {}) {
  console.log(JSON.stringify({ event: name, at: new Date().toISOString(), ...fields }));
}

let app;
try {
  const config = configuration();
  app = await createApplication(config);
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(config.port, config.host, resolve);
  });
  log('listening', { host: config.host, port: config.port });
} catch (error) {
  console.error(JSON.stringify({
    event: 'startup_failed', at: new Date().toISOString(),
    name: error?.name || 'Error', message: error instanceof ConfigError ? error.message : undefined,
  }));
  process.exit(1);
}

let stopping = false;
async function stop(signal) {
  if (stopping) return;
  stopping = true;
  log('stopping', { signal });
  try {
    await app.close();
  } finally {
    process.exit(0);
  }
}

process.on('SIGTERM', () => { stop('SIGTERM'); });
process.on('SIGINT', () => { stop('SIGINT'); });
