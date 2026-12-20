'use strict';

// Serve the official SDK's original ES modules, including its lazy-loaded chunks.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
for (const name of ['player', 'auth', 'event-producer']) {
  const source = path.dirname(require.resolve('@tidal-music/' + name));
  const dest = path.join(root, 'public', 'sdk', name);
  fs.mkdirSync(dest, { recursive: true });
  for (const file of fs.readdirSync(source)) {
    if (file.endsWith('.js')) fs.copyFileSync(path.join(source, file), path.join(dest, file));
  }
}
// No secrets here. Client IDs identify the public OAuth application.
fs.writeFileSync(path.join(root, 'public', 'config.json'), JSON.stringify({
  clientId: (process.env.TIDAL_CLIENT_ID || '').trim(),
}));
