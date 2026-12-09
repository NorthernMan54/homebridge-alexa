/* global process */
'use strict';

const fs = require('fs');
const path = require('path');

let HomebridgePluginUiServer;
try {
  ({ HomebridgePluginUiServer } = require('@homebridge/plugin-ui-utils'));
} catch {
  const candidates = [
    path.resolve(process.execPath, '..', '..', 'lib', 'node_modules', 'homebridge-config-ui-x', 'node_modules', '@homebridge', 'plugin-ui-utils'),
    '/opt/homebridge/lib/node_modules/homebridge-config-ui-x/node_modules/@homebridge/plugin-ui-utils',
    '/usr/local/lib/node_modules/homebridge-config-ui-x/node_modules/@homebridge/plugin-ui-utils'
  ];
  const found = candidates.find((c) => fs.existsSync(c));
  ({ HomebridgePluginUiServer } = require(found || '@homebridge/plugin-ui-utils'));
}

class AlexaDuplexUiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    this.onRequest('/duplex-inventory', this.getDuplexInventory.bind(this));
    this.ready();
  }

  async getDuplexInventory() {
    const storagePath = this.homebridgeStoragePath || '';
    const invPath = path.join(storagePath, 'persist', 'alexa-duplex-inventory.json');
    const authPath = path.join(storagePath, 'persist', 'alexa-inbound-auth.json');
    let inventory = { updatedAt: null, outboundCount: 0, inbound: [], filtered: [] };
    if (storagePath && fs.existsSync(invPath)) {
      try {
        inventory = JSON.parse(fs.readFileSync(invPath, 'utf8'));
      } catch {
        // Ignore malformed cache file
      }
    }
    return {
      authLinked: Boolean(storagePath && fs.existsSync(authPath)),
      ...inventory
    };
  }
}

(() => new AlexaDuplexUiServer())();
