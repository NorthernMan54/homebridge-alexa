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


function getConfigPath(cfgPath) {
  if (cfgPath) return cfgPath;
  if (process.env.HOMEBRIDGE_CONFIG_PATH) return process.env.HOMEBRIDGE_CONFIG_PATH;
  const base = process.env.HOMEBRIDGE_STORAGE_PATH || '/var/lib/homebridge';
  return path.join(base, 'config.json');
}

function getAlexaSandboxStatus(cfgPath) {
  const p = getConfigPath(cfgPath);
  const cfg = readJsonSafe(p, { platforms: [] });
  const plat = (cfg.platforms || []).find((x) => x && x.platform === 'Alexa3DShowcase');
  return { enabled: Boolean(plat), port: (plat && plat.port) || 8589 };
}

function toggleAlexaSandboxConfig(cfgPath, enable) {
  const p = getConfigPath(cfgPath);
  const cfg = readJsonSafe(p, { platforms: [] });
  cfg.platforms = Array.isArray(cfg.platforms) ? cfg.platforms : [];
  const idx = cfg.platforms.findIndex((x) => x && x.platform === 'Alexa3DShowcase');
  if (enable && idx < 0) {
    cfg.platforms.push({
      platform: 'Alexa3DShowcase',
      name: 'Alexa 3D Sandbox',
      port: 8589,
      _bridge: { username: '0E:58:89:3D:41:01', port: 51840 }
    });
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
  } else if (!enable && idx >= 0) {
    cfg.platforms.splice(idx, 1);
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
  }
  return getAlexaSandboxStatus(p);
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
    sandbox: getAlexaSandboxStatus(),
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
      this.onRequest('/toggle-3d-sandbox', async (body) => toggleAlexaSandboxConfig(this.homebridgeConfigPath, Boolean(body && body.enable)));
      this.ready();
    }
  }
  (() => new AlexaDuplexUiServer())();
} else {
  const handlers = {
    '/duplex-inventory': async () => readAlexaDuplexInventory(process.env.HOMEBRIDGE_STORAGE_PATH),
    '/toggle-3d-sandbox': async (body) => toggleAlexaSandboxConfig(process.env.HOMEBRIDGE_CONFIG_PATH, Boolean(body && body.enable))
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
