import { configuration } from './config.mjs';
import { Store } from './store.mjs';

process.umask(0o077);

const action = process.argv[2] || 'list';
let config;
let store;
try {
  config = configuration();
  store = new Store(config);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

try {
  if (action === 'list') {
    for (const session of store.listSessions()) {
      console.log(`${session.id}\t${session.displayName}\t${new Date(session.lastSeen).toISOString()}\t${new Date(session.expiresAt).toISOString()}\t${session.userAgent.slice(0, 80)}`);
    }
  } else if (action === 'revoke') {
    const id = process.argv[3];
    if (!id) {
      console.error('Usage: admin.mjs revoke <session-id>');
      process.exitCode = 1;
    } else {
      store.revokeSession(id);
      console.log(`revoked ${id}`);
    }
  } else if (action === 'revoke-all') {
    const count = store.revokeAllSessions();
    console.log(`revoked ${count} sessions`);
  } else {
    console.error('Usage: admin.mjs list|revoke <session-id>|revoke-all');
    process.exitCode = 1;
  }
} finally {
  store.close();
}
