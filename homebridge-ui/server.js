/* global process */
'use strict';

const fs = require('fs');
const path = require('path');

function readJsonSafe(p, fallback) {
  try {
    if (p && fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  } catch {
    // Ignore malformed cache
  }
  return fallback;
}

function readAlexaDuplexInventory(storagePath) {
  const base = storagePath || process.env.HOMEBRIDGE_STORAGE_PATH || '/var/lib/homebridge';
  const invPath = path.join(base, 'persist', 'alexa-duplex-inventory.json');
  const outPath = path.join(base, 'persist', 'alexa-outbound-inventory.json');
  const authPath = path.join(base, 'persist', 'alexa-inbound-auth.json');

  const inv = readJsonSafe(invPath, { updatedAt: null, outboundCount: 0, inbound: [], filtered: [] });
  const outInv = readJsonSafe(outPath, { updatedAt: null, outbound: [] });
  const outboundList = Array.isArray(outInv.outbound) ? outInv.outbound : [];

  return {
    authLinked: fs.existsSync(authPath),
    updatedAt: inv.updatedAt || outInv.updatedAt || null,
    outboundCount: outboundList.length || inv.outboundCount || 0,
    outbound: outboundList,
    inbound: Array.isArray(inv.inbound) ? inv.inbound : [],
    filtered: Array.isArray(inv.filtered) ? inv.filtered : []
  };
}

let HomebridgePluginUiServer;
try {
  ({ HomebridgePluginUiServer } = require('@homebridge/plugin-ui-utils'));
} catch {
  HomebridgePluginUiServer = undefined;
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
  const handlers = {
    '/duplex-inventory': async () => readAlexaDuplexInventory(process.env.HOMEBRIDGE_STORAGE_PATH)
  };

  process.addListener('message', async (request) => {
    if (!request || request.action !== 'request') return;
    const fn = handlers[request.path];
    if (!fn) {
      if (process.send) {
        process.send({
          action: 'response',
          payload: { requestId: request.requestId, success: false, data: { message: 'Not Found', path: request.path } }
        });
      }
      return;
    }
    try {
      const data = await fn(request.body || {});
      if (process.send) {
        process.send({
          action: 'response',
          payload: { requestId: request.requestId, success: true, data }
        });
      }
    } catch (err) {
      if (process.send) {
        process.send({
          action: 'response',
          payload: { requestId: request.requestId, success: false, data: { message: err.message } }
        });
      }
    }
  });

  process.on('disconnect', () => {
    process.kill(process.pid, 'SIGTERM');
  });

  if (process.send) {
    process.send({ action: 'ready', payload: { server: true } });
  }
}
