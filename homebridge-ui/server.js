/* global process */
'use strict';

const fs = require('fs');
const path = require('path');

function readAlexaDuplexInventory(storagePath) {
  const invPath = path.join(storagePath || '', 'persist', 'alexa-duplex-inventory.json');
  const authPath = path.join(storagePath || '', 'persist', 'alexa-inbound-auth.json');
  let inventory = { updatedAt: null, outboundCount: 0, inbound: [], filtered: [] };
  if (storagePath && fs.existsSync(invPath)) {
    try {
      inventory = JSON.parse(fs.readFileSync(invPath, 'utf8'));
    } catch {
      // Ignore unreadable cache
    }
  }
  return {
    authLinked: Boolean(storagePath && fs.existsSync(authPath)),
    ...inventory
  };
}

let HomebridgePluginUiServer;
try {
  ({ HomebridgePluginUiServer } = require('@homebridge/plugin-ui-utils'));
} catch {
  HomebridgePluginUiServer = null;
}

if (HomebridgePluginUiServer) {
  class AlexaDuplexUiServer extends HomebridgePluginUiServer {
    constructor() {
      super();
      this.onRequest('/duplex-inventory', async () => readAlexaDuplexInventory(this.homebridgeStoragePath));
      this.ready();
    }
  }
  (() => new AlexaDuplexUiServer())();
} else {
  // Native zero-dependency Homebridge UI v4/v5 child_process.fork IPC handler
  const storagePath = process.env.HOMEBRIDGE_STORAGE_PATH || '/var/lib/homebridge';
  const handlers = {
    '/duplex-inventory': async () => readAlexaDuplexInventory(storagePath)
  };

  process.on('message', async (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.action === 'request' && msg.payload) {
      const { id, path: reqPath, body } = msg.payload;
      const fn = handlers[reqPath];
      try {
        const data = fn ? await fn(body) : { error: 'Unknown route' };
        if (process.send) {
          process.send({ action: 'response', payload: { id, data } });
        }
      } catch (err) {
        if (process.send) {
          process.send({ action: 'error', payload: { id, message: err.message } });
        }
      }
    }
  });

  if (process.send) {
    process.send({ action: 'ready' });
  }
}
