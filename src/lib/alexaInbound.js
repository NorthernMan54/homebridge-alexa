'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const INBOUND_MANUFACTURER = 'homebridge-alexa-inbound';
const INBOUND_SERIAL_PREFIX = 'ALX-IN-';

/**
 * Subnet-aware LAN IPv4 detector (supports /23 networks such as 192.168.6.0/23 -> 192.168.6.x & 192.168.7.x)
 */
function detectLanIpv4() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface && iface.family === 'IPv4' && !iface.internal) {
        return { address: iface.address, netmask: iface.netmask, cidr: iface.cidr || '' };
      }
    }
  }
  return { address: '127.0.0.1', netmask: '255.255.255.0', cidr: '127.0.0.1/8' };
}

// eslint-disable-next-line no-unused-vars
function hsvToRgbHex(h, s, v) {
  const c = (v / 100) * (s / 100);
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = (v / 100) - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const toHex = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

// Official Alexa.ColorController colorName palette (never returns 'white', which is invalid for setColor)
const ALEXA_NAMED_COLORS = [
  { name: 'red', h: 0, s: 100 },
  { name: 'crimson', h: 348, s: 90 },
  { name: 'salmon', h: 6, s: 58 },
  { name: 'coral', h: 16, s: 68 },
  { name: 'orange_red', h: 16, s: 100 },
  { name: 'dark_orange', h: 33, s: 100 },
  { name: 'orange', h: 39, s: 100 },
  { name: 'gold', h: 51, s: 100 },
  { name: 'yellow', h: 60, s: 100 },
  { name: 'lemon_chiffon', h: 54, s: 20 },
  { name: 'lime_green', h: 90, s: 100 },
  { name: 'green', h: 120, s: 100 },
  { name: 'sea_green', h: 146, s: 65 },
  { name: 'turquoise', h: 174, s: 72 },
  { name: 'cyan', h: 180, s: 100 },
  { name: 'light_blue', h: 195, s: 25 },
  { name: 'sky_blue', h: 197, s: 71 },
  { name: 'dodger_blue', h: 210, s: 100 },
  { name: 'blue', h: 240, s: 100 },
  { name: 'indigo', h: 275, s: 100 },
  { name: 'purple', h: 285, s: 95 },
  { name: 'violet', h: 300, s: 45 },
  { name: 'magenta', h: 300, s: 100 },
  { name: 'deep_pink', h: 328, s: 100 },
  { name: 'hot_pink', h: 330, s: 59 },
  { name: 'pink', h: 350, s: 25 },
  { name: 'lavender', h: 240, s: 20 }
];

const ALEXA_CCT_TIERS = [
  { kelvin: 2200, name: 'warm_white' },
  { kelvin: 2700, name: 'soft_white' },
  { kelvin: 4000, name: 'white' },
  { kelvin: 5500, name: 'daylight_white' },
  { kelvin: 7000, name: 'cool_white' }
];

// eslint-disable-next-line no-unused-vars
function snapAlexaCctTier(kelvin) {
  let best = ALEXA_CCT_TIERS[2];
  let bestDiff = Infinity;
  for (const t of ALEXA_CCT_TIERS) {
    const d = Math.abs(kelvin - t.kelvin);
    if (d < bestDiff) {
      bestDiff = d;
      best = t;
    }
  }
  return best;
}

// eslint-disable-next-line no-unused-vars
function closestAlexaColorName(h, s) {
  let best = 'red';
  let bestDist = Infinity;
  for (const c of ALEXA_NAMED_COLORS) {
    let dh = Math.abs(h - c.h);
    if (dh > 180) dh = 360 - dh;
    const ds = Math.abs(s - c.s) * 0.35;
    const dist = dh + ds;
    if (dist < bestDist) {
      bestDist = dist;
      best = c.name;
    }
  }
  return best;
}

class AlexaInboundManager {
  constructor(platform, api, log, config) {
    this.platform = platform;
    this.api = api;
    this.log = log;
    this.config = config || {};

    this.enabled = Boolean(this.config.inbound); // Opt-in (`inbound: true`) for 100% backward compatibility
    this.amazonDomain = this.config.amazonDomain || 'amazon.com';
    this.baseAmazonPage = this.config.baseAmazonPage || 'amazon.com';
    this.acceptLanguage = this.config.acceptLanguage || 'en-US';
    this.proxyPort = Number(this.config.authProxyPort) || 7280;
    this.pollIntervalSec = Math.max(30, Number(this.config.inboundPollSec) || 60);
    this.autoPurgeTwinGhosts = this.config.autoPurgeTwinGhosts !== false;

    const persistDir = path.join(this.api.user.storagePath(), 'persist');
    if (!fs.existsSync(persistDir)) fs.mkdirSync(persistDir, { recursive: true });
    this.authFile = path.join(persistDir, 'alexa-inbound-auth.json');
    this.seedAuthFile = this.config.inboundAuthFile || null;

    this.alexa = null;
    this.pollTimer = null;
    this.coalesceTimers = new Map();
    this.managedEntities = new Map(); // entityId -> { uuid, accessory, kind, meta, state }
  }

  _loadAlexaRemoteClass() {
    try {
      return require('alexa-remote2');
    } catch {
      return null;
    }
  }

  _ensureSeededAuth() {
    if (fs.existsSync(this.authFile)) {
      try {
        const d = JSON.parse(fs.readFileSync(this.authFile, 'utf8'));
        if (d && (d.refreshToken || d.localCookie)) return d;
      } catch {
      // Ignore non-fatal cleanup error
    }
    }
    if (this.seedAuthFile && fs.existsSync(this.seedAuthFile)) {
      try {
        const seed = JSON.parse(fs.readFileSync(this.seedAuthFile, 'utf8'));
        if (seed && (seed.refreshToken || seed.localCookie)) {
          fs.writeFileSync(this.authFile, JSON.stringify(seed, null, 2), 'utf8');
          this.log.info(`[AlexaDuplex-Inbound] Bootstrapped independent Amazon auth token into ${this.authFile}`);
          return seed;
        }
      } catch (e) {
        this.log.warn(`[AlexaDuplex-Inbound] Could not read seed auth file: ${e.message}`);
      }
    }
    return null;
  }


  /**
   * Hook for homebridge.ca cloud service (or external auth provider) to deliver or rotate
   * the user's Amazon session/refreshToken bundle without requiring a local browser proxy.
   */
  applyCloudAuthBundle(authBundle) {
    if (!authBundle || (!authBundle.refreshToken && !authBundle.localCookie)) return false;
    try {
      fs.writeFileSync(this.authFile, JSON.stringify(authBundle, null, 2), 'utf8');
      this.log.info('[AlexaDuplex-Inbound] Applied updated Amazon session bundle from cloud auth provider.');
      if (!this.alexa && this.enabled) {
        this.start();
      }
      return true;
    } catch (e) {
      this.log.warn(`[AlexaDuplex-Inbound] Failed saving cloud auth bundle: ${e.message}`);
      return false;
    }
  }

  start() {
    if (!this.enabled) {
      this.log.info('[AlexaDuplex-Inbound] Inbound Alexa -> HomeKit sync disabled via config (`inbound: false`).');
      return;
    }

    const AlexaRemote = this._loadAlexaRemoteClass();
    if (!AlexaRemote) {
      this.log.error('[AlexaDuplex-Inbound] `alexa-remote2` module not found; skipping inbound Alexa sync.');
      return;
    }

    const lan = detectLanIpv4();
    const savedCookie = this._ensureSeededAuth();
    this.alexa = new AlexaRemote();

    this.alexa.on('cookie', (cookieData) => {
      try {
        if (cookieData && (cookieData.refreshToken || cookieData.localCookie || typeof cookieData === 'object')) {
          const merged = Object.assign({}, savedCookie || {}, typeof cookieData === 'object' ? cookieData : { localCookie: cookieData });
          fs.writeFileSync(this.authFile, JSON.stringify(merged, null, 2), 'utf8');
          this.log.info('[AlexaDuplex-Inbound] Auto-refreshed & persisted Amazon session token.');
        }
      } catch (e) {
        this.log.warn(`[AlexaDuplex-Inbound] Failed persisting refreshed cookie: ${e.message}`);
      }
    });

    const initOpts = {
      cookie: savedCookie || undefined,
      amazonPage: (savedCookie && savedCookie.amazonPage) || this.amazonDomain,
      baseAmazonPage: this.baseAmazonPage,
      acceptLanguage: this.acceptLanguage,
      amazonPageProxyLanguage: this.acceptLanguage.replace('-', '_'),
      proxyOnly: !savedCookie,
      setupProxy: !savedCookie,
      proxyOwnIp: lan.address,
      proxyPort: this.proxyPort,
      proxyListenBind: '0.0.0.0',
      useWsMqtt: false,
      cookieRefreshInterval: 4 * 24 * 60 * 60 * 1000 // Auto-renew every 4 days
    };

    this.log.info(`[AlexaDuplex-Inbound] Connecting to Amazon (${initOpts.amazonPage}) on LAN ${lan.cidr || lan.address}...`);
    this.alexa.init(initOpts, async (err) => {
      if (err) {
        const msg = err.message || String(err);
        if (msg.includes('Please open')) {
          this.log.warn(`[AlexaDuplex-Inbound] One-time Amazon login needed -> Open http://${lan.address}:${this.proxyPort}/ in a desktop browser!`);
          return;
        }
        this.log.error(`[AlexaDuplex-Inbound] Amazon auth error: ${msg}`);
        return;
      }

      this.log.info('[AlexaDuplex-Inbound] Amazon Smart Home GraphQL session authenticated!');
      await this.syncInventoryAndStates(true);

      if (this.pollTimer) clearInterval(this.pollTimer);
      this.pollTimer = setInterval(() => {
        this.syncInventoryAndStates(false).catch((e) =>
          this.log.debug(`[AlexaDuplex-Inbound] Background poll skipped: ${e.message}`)
        );
      }, this.pollIntervalSec * 1000);
    });
  }

  postGraphQL(query, variables = undefined, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
      if (!this.alexa) return reject(new Error('Alexa client not initialized'));
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`GraphQL timeout after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      this.alexa.httpsGet(
        true,
        '/nexus/v1/graphql',
        (err, res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) return reject(err);
          resolve(res || {});
        },
        {
          method: 'POST',
          data: JSON.stringify(variables ? { query, variables } : { query }),
          headers: { 'Content-Type': 'application/json' }
        }
      );
    });
  }

  /**
   * Automatic Zero-Config Classifier:
   * Rejects 100% of Homebridge outbound echoes, 3D Digital Twin ghosts, virtual rooms, Echoes, Sonos voice endpoints, TVs & Cameras.
   */
  _shouldImportEndpoint(item, outboundIds) {
    const la = item.legacyAppliance || {};
    const entityId = la.entityId || item.id || '';
    const endpointId = item.endpointId || la.applianceId || '';
    const rawName =
      (item.friendlyNameObject && item.friendlyNameObject.value && item.friendlyNameObject.value.text) ||
      la.friendlyName ||
      '';
    const desc = String(la.friendlyDescription || '');
    const mfr = String(
      (item.manufacturer && item.manufacturer.value && item.manufacturer.value.text) ||
      la.manufacturerName ||
      ''
    );
    const primaryCat = String(
      (item.displayCategories && item.displayCategories.primary && item.displayCategories.primary.value) ||
      (Array.isArray(la.applianceTypes) && la.applianceTypes[0]) ||
      'OTHER'
    ).toUpperCase();

    if (!entityId || !rawName) return { import: false, reason: 'missing_id_or_name' };
    if (String(entityId).startsWith('virtual@')) return { import: false, reason: 'amazon_virtual_group' };

    // 1. Outbound Homebridge & 3D Digital Twin Sandbox Echo Immunity!
    if (outboundIds.has(endpointId) || outboundIds.has(entityId)) {
      return { import: false, reason: 'outbound_ledger_match' };
    }
    if (/^(homebridge|3D Digital Twin Sandbox)\b/i.test(desc) || (this.config.bridgeNamePrefix && desc.toLowerCase().startsWith(String(this.config.bridgeNamePrefix).toLowerCase()))) {
      const isTwinGhost = /^3D Digital Twin Sandbox\b/i.test(desc);
      return { import: false, reason: isTwinGhost ? 'twin_sandbox_ghost' : 'homebridge_outbound_echo', isTwinGhost };
    }
    if (/homebridge|NorthernMan54|VirtualSmartWorld/i.test(`${mfr} ${desc}`)) {
      return { import: false, reason: 'homebridge_manufacturer' };
    }

    // 2. Skip Virtual Rooms / Synthetic Groups (e.g. "[WiZ] Virtual device (Room/Home)", Alexa Room Groups)
    if (/Virtual group for all|Virtual device\s*\((Room|Home)\)/i.test(desc)) {
      return { import: false, reason: 'vendor_virtual_room' };
    }
    if (primaryCat === 'GROUP' || primaryCat === 'SCENE_TRIGGER' || primaryCat === 'ACTIVITY_TRIGGER') {
      return { import: false, reason: 'group_or_scene' };
    }

    // 3. Skip Voice Assistants, Cameras, Speakers & TVs (unless user explicitly opts in via includeCategories)
    const excludedCats = new Set(['ALEXA_VOICE_ENABLED', 'CAMERA', 'SPEAKERS', 'SPEAKER', 'TV', 'TELEVISION', 'REMOTE']);
    if (excludedCats.has(primaryCat)) {
      return { import: false, reason: `excluded_category:${primaryCat}` };
    }

    // 4. Inspect controllable Smart Home capabilities
    const caps = Array.isArray(la.capabilities) ? la.capabilities : [];
    const ifaces = new Set(caps.map((c) => c && c.interfaceName).filter(Boolean));
    const hasPower = ifaces.has('Alexa.PowerController');
    const hasThermo = ifaces.has('Alexa.ThermostatController');

    if (!hasPower && !hasThermo) {
      return { import: false, reason: 'no_power_or_thermostat_capability' };
    }

    // Determine exact HomeKit Service Type & Capability Profile
    let hkKind;
    let displayName = rawName.trim();

    // Auto-disambiguate bare "Light" belonging to a Tuya Smart Fan so Siri doesn't confuse "Light" with all room lights!
    if (/^light$/i.test(displayName) && /fan/i.test(desc)) {
      displayName = 'Fan Light';
    }
    // Disambiguate Dyson Purifier named "Bedroom" so Siri "turn off Bedroom" doesn't turn off every bedroom light!
    if (/^bedroom$/i.test(displayName) && /HP04|dyson|purifier/i.test(`${desc} ${mfr} ${primaryCat}`)) {
      displayName = 'Bedroom Dyson';
    }

    const rangeCaps = caps.filter((c) => c && c.interfaceName === 'Alexa.RangeController');
    const fanRangeCap = rangeCaps.find((c) => /fan|speed/i.test(String(c.instance || ''))) || null;
    const toggleCaps = caps.filter((c) => c && c.interfaceName === 'Alexa.ToggleController');
    const oscToggle = toggleCaps.find((c) => /oscillat/i.test(String(c.instance || ''))) || null;
    const autoToggle = toggleCaps.find((c) => /auto/i.test(String(c.instance || ''))) || null;
    const dirMode = caps.find((c) => c && c.interfaceName === 'Alexa.ModeController' && /direction/i.test(String(c.instance || ''))) || null;

    if (hasThermo || primaryCat === 'THERMOSTAT' || primaryCat === 'AIR_CONDITIONER') {
      hkKind = 'Thermostat';
    } else if (primaryCat === 'FAN' || primaryCat === 'AIR_PURIFIER' || fanRangeCap) {
      hkKind = 'Fanv2';
    } else if (
      primaryCat === 'LIGHT' ||
      ifaces.has('Alexa.BrightnessController') ||
      ifaces.has('Alexa.ColorController') ||
      ifaces.has('Alexa.ColorTemperatureController')
    ) {
      hkKind = 'Lightbulb';
    } else if (primaryCat === 'SWITCH') {
      hkKind = 'Switch';
    } else {
      hkKind = 'Outlet';
    }

    const minSpeed = (fanRangeCap && fanRangeCap.configuration && fanRangeCap.configuration.supportedRange && fanRangeCap.configuration.supportedRange.minimumValue) || 1;
    const maxSpeed = (fanRangeCap && fanRangeCap.configuration && fanRangeCap.configuration.supportedRange && fanRangeCap.configuration.supportedRange.maximumValue) || 100;

    return {
      import: true,
      meta: {
        entityId,
        endpointId: item.id || endpointId,
        applianceId: la.applianceId || endpointId,
        rawName,
        displayName,
        description: desc,
        manufacturer: mfr || 'Alexa Smart Home',
        primaryCat,
        hkKind,
        hasPower,
        hasBrightness: ifaces.has('Alexa.BrightnessController'),
        hasColor: ifaces.has('Alexa.ColorController'),
        hasCct: ifaces.has('Alexa.ColorTemperatureController'),
        hasThermo,
        hasTempSensor: ifaces.has('Alexa.TemperatureSensor'),
        fanSpeedInstance: fanRangeCap ? fanRangeCap.instance : null,
        fanMinSpeed: Number(minSpeed) || 1,
        fanMaxSpeed: Number(maxSpeed) || 100,
        oscInstance: oscToggle ? oscToggle.instance : null,
        autoInstance: autoToggle ? autoToggle.instance : null,
        dirInstance: dirMode ? dirMode.instance : null
      }
    };
  }

  async syncInventoryAndStates(isInitial = false) {
    // Fast single-request GraphQL discovery + inline feature state snapshot!
    const query = `query DuplexSmartHomeSync {
      endpoints(endpointsQueryParams: { paginationParams: { disablePagination: true } }) {
        items {
          id
          endpointId
          friendlyNameObject { value { text } }
          displayCategories { primary { value } }
          manufacturer { value { text } }
          model { value { text } }
          legacyAppliance {
            applianceId
            entityId
            friendlyName
            friendlyDescription
            manufacturerName
            applianceTypes
            capabilities
          }
          features {
            name
            instance
            properties {
              name
              __typename
              ... on Power { powerStateValue }
              ... on Brightness { brightnessStateValue }
              ... on Color { colorStateValue { hue saturation brightness } }
              ... on ColorTemperature { colorTemperatureInKelvinStateValue }
              ... on ThermostatMode { thermostatModeValue }
              ... on Setpoint { value { value scale } }
              ... on TemperatureSensor { value { value scale } }
              ... on RangeValue { rangeValue { value } }
              ... on ToggleState { toggleStateValue }
            }
          }
        }
      }
    }`;

    const res = await this.postGraphQL(query, undefined, 15000);
    const items = (((res || {}).data || {}).endpoints || {}).items;
    if (!Array.isArray(items)) {
      if (res && res.errors) {
        this.log.warn(`[AlexaDuplex-Inbound] GraphQL warning: ${res.errors[0]?.message}`);
      }
      return;
    }

    const outboundIds = (this.platform && this.platform.exportedEndpointIds) || new Set();
    const activeUuids = new Set();
    const twinGhostsToPurge = [];

    for (const item of items) {
      const decision = this._shouldImportEndpoint(item, outboundIds);
      if (!decision.import) {
        if (isInitial && decision.isTwinGhost && this.autoPurgeTwinGhosts && item.id) {
          twinGhostsToPurge.push({
            id: item.id,
            applianceId: item.legacyAppliance && item.legacyAppliance.applianceId,
            name: (item.legacyAppliance && item.legacyAppliance.friendlyName) || item.id
          });
        }
        continue;
      }

      const meta = decision.meta;
      const entry = this._ensureHomeKitAccessory(meta);
      activeUuids.add(entry.uuid);
      this._applyGraphQlFeaturesToState(entry, item.features || []);
    }

    // Prune any previously-imported ALX-IN-* accessory that no longer exists in Alexa
    if (this.platform && this.platform.cachedAccessories) {
      for (const [uuid, acc] of Array.from(this.platform.cachedAccessories.entries())) {
        const infoSvc = acc.getService(this.api.hap.Service.AccessoryInformation);
        const sn = String(infoSvc?.getCharacteristic(this.api.hap.Characteristic.SerialNumber)?.value || '');
        if (sn.startsWith(INBOUND_SERIAL_PREFIX) && !activeUuids.has(uuid)) {
          this.log.info(`[AlexaDuplex-Inbound] Pruning removed Alexa inbound accessory: ${acc.displayName}`);
          try {
            this.api.unregisterPlatformAccessories('homebridge-alexa', 'Alexa', [acc]);
          } catch {
      // Ignore non-fatal cleanup error
    }
          this.platform.cachedAccessories.delete(uuid);
        }
      }
    }

    if (isInitial) {
      const summary = Array.from(this.managedEntities.values())
        .map((e) => `${e.meta.displayName} [${e.meta.hkKind}]`)
        .join(', ');
      this.log.info(`[AlexaDuplex-Inbound] Auto-imported ${this.managedEntities.size} Alexa-only device(s) into HomeKit (0 loops): ${summary || 'none'}`);

      // Automatically clean up leaked "3D Digital Twin Sandbox ..." ghosts in Alexa Cloud!
      if (twinGhostsToPurge.length > 0) {
        this._purgeTwinGhosts(twinGhostsToPurge).catch((e) =>
          this.log.debug(`[AlexaDuplex-Inbound] Twin ghost cleanup note: ${e.message}`)
        );
      }
    }
  }

  async _purgeTwinGhosts(ghosts) {
    this.log.info(`[AlexaDuplex-Inbound] Auto-purging ${ghosts.length} stale '3D Digital Twin Sandbox' ghost endpoint(s) from Alexa cloud...`);
    let purged = 0;
    for (const g of ghosts) {
      try {
        await this.postGraphQL(
          `mutation ForgetGhost($input: ForgetEndpointInput!) {
            forgetEndpoint(forgetEndpointInput: $input) { __typename }
          }`,
          { input: { endpointId: g.id, allowDmsBackedEndpoint: true } },
          6000
        );
        purged++;
      } catch {
        if (g.applianceId && this.alexa && typeof this.alexa.deleteSmarthomeDevice === 'function') {
          await new Promise((r) => this.alexa.deleteSmarthomeDevice(g.applianceId, () => r()));
          purged++;
        }
      }
    }
    this.log.info(`[AlexaDuplex-Inbound] Purged ${purged}/${ghosts.length} '3D Digital Twin Sandbox' ghost(s) from Alexa!`);
  }

  _ensureHomeKitAccessory(meta) {
    const S = this.api.hap.Service;
    const C = this.api.hap.Characteristic;
    const uuid = this.api.hap.uuid.generate(`${INBOUND_SERIAL_PREFIX}${meta.entityId}`);

    let existing = this.managedEntities.get(meta.entityId);
    let acc = existing ? existing.accessory : (this.platform.cachedAccessories && this.platform.cachedAccessories.get(uuid));
    let isNew = false;

    if (!acc) {
      acc = new this.api.platformAccessory(meta.displayName, uuid);
      isNew = true;
    }

    // Stamp AccessoryInformation with INBOUND_MANUFACTURER + ALX-IN-* so NorthernMan outbound HAP scanner skips it 100%!
    const info = acc.getService(S.AccessoryInformation) || acc.addService(S.AccessoryInformation);
    info
      .setCharacteristic(C.Manufacturer, INBOUND_MANUFACTURER)
      .setCharacteristic(C.Model, `${meta.manufacturer} (${meta.hkKind})`)
      .setCharacteristic(C.SerialNumber, `${INBOUND_SERIAL_PREFIX}${meta.entityId}`)
      .setCharacteristic(C.Name, meta.displayName);

    if (!existing) {
      existing = {
        uuid,
        accessory: acc,
        meta,
        svc: null,
        bound: false,
        state: {
          on: false,
          brightness: 100,
          hue: 0,
          saturation: 0,
          mired: 250,
          currentTempC: 22,
          targetTempC: 22,
          thermoMode: 'COOL', // OFF | HEAT | COOL | AUTO
          fanSpeedPct: 50,
          swing: false,
          autoFan: false,
          clockwise: true
        }
      };
      this.managedEntities.set(meta.entityId, existing);
    } else {
      existing.meta = meta;
    }

    this._bindHomeKitService(existing);

    if (isNew) {
      this.platform.cachedAccessories.set(uuid, acc);
      this.api.registerPlatformAccessories('homebridge-alexa', 'Alexa', [acc]);
      this.log.info(`[AlexaDuplex-Inbound] Registered new HomeKit ${meta.hkKind}: "${meta.displayName}" (from Alexa "${meta.rawName}")`);
    }

    return existing;
  }

  _bindHomeKitService(entry) {
    if (entry.bound) return;
    entry.bound = true;

    const S = this.api.hap.Service;
    const C = this.api.hap.Characteristic;
    const { accessory: acc, meta, state } = entry;

    if (meta.hkKind === 'Thermostat') {
      const svc = acc.getService(S.Thermostat) || acc.addService(S.Thermostat, meta.displayName);
      entry.svc = svc;

      svc.getCharacteristic(C.TemperatureDisplayUnits)
        .onGet(() => C.TemperatureDisplayUnits.CELSIUS)
        .onSet(() => {});

      svc.getCharacteristic(C.CurrentTemperature)
        .onGet(() => state.currentTempC);

      svc.getCharacteristic(C.TargetTemperature)
        .setProps({ minValue: 16, maxValue: 30, minStep: 1 })
        .onGet(() => state.targetTempC)
        .onSet((val) => {
          const t = Math.max(16, Math.min(30, Math.round(Number(val) || 22)));
          state.targetTempC = t;
          this._scheduleControl(meta.entityId, 'thermostat_temp', async () => {
            if (!state.on) {
              state.on = true;
              await this._sendFeatureOp(meta, 'power', 'turnOn');
            }
            await this._sendFeatureOp(meta, 'thermostat', 'setTargetSetpoint', null, {
              targetSetpoint: { value: t, scale: 'CELSIUS' }
            });
          });
        });

      svc.getCharacteristic(C.CurrentHeatingCoolingState)
        .onGet(() => {
          if (!state.on || state.thermoMode === 'OFF') return C.CurrentHeatingCoolingState.OFF;
          if (state.thermoMode === 'HEAT') return C.CurrentHeatingCoolingState.HEAT;
          return C.CurrentHeatingCoolingState.COOL;
        });

      svc.getCharacteristic(C.TargetHeatingCoolingState)
        .onGet(() => {
          if (!state.on || state.thermoMode === 'OFF') return C.TargetHeatingCoolingState.OFF;
          if (state.thermoMode === 'HEAT') return C.TargetHeatingCoolingState.HEAT;
          if (state.thermoMode === 'AUTO') return C.TargetHeatingCoolingState.AUTO;
          return C.TargetHeatingCoolingState.COOL;
        })
        .onSet((val) => {
          if (val === C.TargetHeatingCoolingState.OFF) {
            state.on = false;
            state.thermoMode = 'OFF';
            svc.updateCharacteristic(C.CurrentHeatingCoolingState, C.CurrentHeatingCoolingState.OFF);
            this._scheduleControl(meta.entityId, 'thermostat_mode', async () => {
              await this._sendFeatureOp(meta, 'power', 'turnOff');
            });
          } else {
            state.on = true;
            const modeStr =
              val === C.TargetHeatingCoolingState.HEAT ? 'HEAT' :
              val === C.TargetHeatingCoolingState.AUTO ? 'AUTO' : 'COOL';
            state.thermoMode = modeStr;
            svc.updateCharacteristic(
              C.CurrentHeatingCoolingState,
              modeStr === 'HEAT' ? C.CurrentHeatingCoolingState.HEAT : C.CurrentHeatingCoolingState.COOL
            );
            this._scheduleControl(meta.entityId, 'thermostat_mode', async () => {
              await this._sendFeatureOp(meta, 'power', 'turnOn');
              await this._sendFeatureOp(meta, 'thermostat', 'setThermostatMode', null, {
                thermostatMode: modeStr
              });
            });
          }
        });
      return;
    }

    if (meta.hkKind === 'Fanv2') {
      const svc = acc.getService(S.Fanv2) || acc.addService(S.Fanv2, meta.displayName);
      entry.svc = svc;

      svc.getCharacteristic(C.Active)
        .onGet(() => (state.on ? C.Active.ACTIVE : C.Active.INACTIVE))
        .onSet((val) => {
          const nextOn = Number(val) === C.Active.ACTIVE;
          state.on = nextOn;
          this._scheduleControl(meta.entityId, 'power', () =>
            this._sendFeatureOp(meta, 'power', nextOn ? 'turnOn' : 'turnOff')
          );
        });

      if (meta.fanSpeedInstance) {
        const stepPct = Math.max(1, Math.round(100 / Math.max(1, meta.fanMaxSpeed)));
        const discreteMinStep = meta.fanMaxSpeed <= 12 ? Math.max(1, Math.floor(100 / meta.fanMaxSpeed)) : 1;
        svc.getCharacteristic(C.RotationSpeed)
          .setProps({ minValue: 0, maxValue: 100, minStep: discreteMinStep })
          .onGet(() => (state.on ? state.fanSpeedPct : 0))
          .onSet((val) => {
            const pct = Number(val) || 0;
            if (pct <= 0) {
              state.on = false;
              svc.updateCharacteristic(C.Active, C.Active.INACTIVE);
              this._scheduleControl(meta.entityId, 'power', () => this._sendFeatureOp(meta, 'power', 'turnOff'));
              return;
            }
            state.on = true;
            state.fanSpeedPct = pct;
            svc.updateCharacteristic(C.Active, C.Active.ACTIVE);
            const span = Math.max(1, meta.fanMaxSpeed - meta.fanMinSpeed);
            const rawStep = Math.max(
              meta.fanMinSpeed,
              Math.min(meta.fanMaxSpeed, Math.round(meta.fanMinSpeed + ((pct - stepPct / 2) / (100 - stepPct / 2)) * span))
            );
            this._scheduleControl(meta.entityId, 'fan_speed', async () => {
              await this._sendFeatureOp(meta, 'power', 'turnOn');
              await this._sendFeatureOp(meta, 'range', 'setRangeValue', meta.fanSpeedInstance, {
                rangeValue: rawStep
              });
            });
          });
      }

      if (meta.oscInstance) {
        svc.getCharacteristic(C.SwingMode)
          .onGet(() => (state.swing ? C.SwingMode.SWING_ENABLED : C.SwingMode.SWING_DISABLED))
          .onSet((val) => {
            const en = Number(val) === C.SwingMode.SWING_ENABLED;
            state.swing = en;
            this._scheduleControl(meta.entityId, 'osc', () =>
              this._sendFeatureOp(meta, 'toggle', en ? 'turnOn' : 'turnOff', meta.oscInstance)
            );
          });
      }

      if (meta.autoInstance) {
        svc.getCharacteristic(C.TargetFanState)
          .onGet(() => (state.autoFan ? C.TargetFanState.AUTO : C.TargetFanState.MANUAL))
          .onSet((val) => {
            const auto = Number(val) === C.TargetFanState.AUTO;
            state.autoFan = auto;
            this._scheduleControl(meta.entityId, 'autofan', () =>
              this._sendFeatureOp(meta, 'toggle', auto ? 'turnOn' : 'turnOff', meta.autoInstance)
            );
          });
      }
      return;
    }

    if (meta.hkKind === 'Lightbulb') {
      const svc = acc.getService(S.Lightbulb) || acc.addService(S.Lightbulb, meta.displayName);
      entry.svc = svc;

      svc.getCharacteristic(C.On)
        .onGet(() => state.on)
        .onSet((val) => {
          state.on = Boolean(val);
          this._scheduleControl(meta.entityId, 'power', () =>
            this._sendFeatureOp(meta, 'power', state.on ? 'turnOn' : 'turnOff')
          );
        });
      if (meta.hasBrightness) {
        svc.getCharacteristic(C.Brightness)
          .onGet(() => state.brightness)
          .onSet((val) => {
            const b = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
            state.brightness = b;
            if (b === 0) {
              state.on = false;
              svc.updateCharacteristic(C.On, false);
              this._scheduleControl(meta.entityId, 'power', () => this._sendFeatureOp(meta, 'power', 'turnOff'));
              return;
            }
            const wasOff = !state.on;
            if (wasOff) {
              state.on = true;
              svc.updateCharacteristic(C.On, true);
            }
            this._scheduleControl(meta.entityId, 'brightness', async () => {
              if (wasOff) {
                await this._sendFeatureOp(meta, 'power', 'turnOn');
                await new Promise((r) => setTimeout(r, 350));
              }
              await this._sendFeatureOp(meta, 'brightness', 'setBrightness', null, { brightness: b });
            });
          });
      }

      if (meta.hasCct) {
        svc.getCharacteristic(C.ColorTemperature)
          .setProps({ minValue: 153, maxValue: 454 })
          .onGet(() => state.mired)
          .onSet((val) => {
            const mired = Math.max(153, Math.min(454, Math.round(Number(val) || 250)));
            state.mired = mired;
            state.saturation = 0;
            const kelvin = Math.max(2200, Math.min(6500, Math.round(1000000 / mired / 50) * 50));
            this._scheduleControl(meta.entityId, 'color_or_cct', () =>
              this._sendCctOp(meta, state, kelvin)
            );
          });
      }

      if (meta.hasColor) {
        svc.getCharacteristic(C.Hue)
          .onGet(() => state.hue)
          .onSet((val) => {
            if (entry.adaptiveLighting && entry.adaptiveLighting.isAdaptiveLightingActive()) {
              entry.adaptiveLighting.disableAdaptiveLighting();
            }
            state.hue = Math.max(0, Math.min(360, Number(val) || 0));
            this._scheduleColorSend(entry);
          });
        svc.getCharacteristic(C.Saturation)
          .onGet(() => state.saturation)
          .onSet((val) => {
            if (entry.adaptiveLighting && entry.adaptiveLighting.isAdaptiveLightingActive()) {
              entry.adaptiveLighting.disableAdaptiveLighting();
            }
            state.saturation = Math.max(0, Math.min(100, Number(val) || 0));
            this._scheduleColorSend(entry);
          });
      }

      if (meta.hasColor && meta.hasCct && meta.hasBrightness && this.api.hap.AdaptiveLightingController && !entry.adaptiveLighting) {
        try {
          entry.adaptiveLighting = new this.api.hap.AdaptiveLightingController(svc);
          acc.configureController(entry.adaptiveLighting);
        } catch {
          // Safe fallback on unit-test mocks
        }
      }
      return;
    }

    // Default: Outlet or Switch (e.g. Fountain Pump Meross Plug)
    const SvcClass = meta.hkKind === 'Switch' ? S.Switch : S.Outlet;
    const svc = acc.getService(SvcClass) || acc.addService(SvcClass, meta.displayName);
    entry.svc = svc;
    if (meta.hkKind === 'Outlet') {
      svc.getCharacteristic(C.OutletInUse).onGet(() => state.on);
    }
    svc.getCharacteristic(C.On)
      .onGet(() => state.on)
      .onSet((val) => {
        state.on = Boolean(val);
        if (meta.hkKind === 'Outlet') svc.updateCharacteristic(C.OutletInUse, state.on);
        this._scheduleControl(meta.entityId, 'power', () =>
          this._sendFeatureOp(meta, 'power', state.on ? 'turnOn' : 'turnOff')
        );
      });
  }

  async _sendCctOp(meta, state, kelvin) {
    if (!state.on) {
      state.on = true;
      await this._sendFeatureOp(meta, 'power', 'turnOn');
      await new Promise((r) => setTimeout(r, 350));
    }
    await this._sendFeatureOp(meta, 'colorTemperature', 'setColorTemperature', null, {
      colorTemperatureInKelvin: kelvin
    });
  }

  _scheduleColorSend(entry) {
    const { meta, state } = entry;
    this._scheduleControl(meta.entityId, 'color_or_cct', async () => {
      if (!state.on) {
        state.on = true;
        await this._sendFeatureOp(meta, 'power', 'turnOn');
        await new Promise((r) => setTimeout(r, 350));
      }
      // Center white on dual RGB+CCT bulbs -> native crisp 4000K white CCT
      if (meta.hasCct && state.saturation <= 5) {
        await this._sendCctOp(meta, state, 4000);
        return;
      }
      // Verified Amazon Nexus GraphQL continuous HSV float payload: { color: { hue, saturation, brightness } }
      const hueFloat = Number(Math.max(0, Math.min(360, state.hue)).toFixed(2));
      const satFloat = Number(Math.max(0, Math.min(1, state.saturation / 100)).toFixed(3));
      const briFloat = Number(Math.max(0.1, Math.min(1, (state.brightness || 100) / 100)).toFixed(3));
      await this._sendFeatureOp(meta, 'color', 'setColor', null, {
        color: {
          hue: hueFloat,
          saturation: satFloat,
          brightness: briFloat
        }
      });
    }, 240);
  }

  _scheduleControl(entityId, slot, fn, delayMs = 240) {
    const key = `${entityId}:${slot}`;
    if (this.coalesceTimers.has(key)) clearTimeout(this.coalesceTimers.get(key));
    this.coalesceTimers.set(
      key,
      setTimeout(async () => {
        this.coalesceTimers.delete(key);
        try {
          await fn();
        } catch (e) {
          this.log.warn(`[AlexaDuplex-Inbound] Command error (${key}): ${e.message}`);
        }
      }, delayMs)
    );
  }

  async _sendFeatureOp(meta, featureName, featureOperationName, instance = null, payload = null) {
    const reqObj = {
      endpointId: meta.endpointId,
      featureName,
      featureOperationName
    };
    if (instance) reqObj.instance = instance;
    if (payload && Object.keys(payload).length > 0) reqObj.payload = payload;

    const mut = `mutation ControlInbound($input: SetEndpointFeaturesInput!) {
      setEndpointFeatures(setEndpointFeaturesInput: $input) {
        featureControlResponses { endpointId featureOperationName }
        errors { endpointId code message }
      }
    }`;

    const res = await this.postGraphQL(mut, { input: { featureControlRequests: [reqObj] } }, 10000);
    const out = res && res.data && res.data.setEndpointFeatures;
    const errs = (out && out.errors) || res.errors || [];
    if (Array.isArray(errs) && errs.length > 0) {
      if (errs[0] && errs[0].code === 'INTERNAL_ERROR' && !reqObj._retried) {
        await new Promise((r) => setTimeout(r, 500));
        const r2 = await this.postGraphQL(mut, { input: { featureControlRequests: [reqObj] } }, 10000);
        const out2 = r2 && r2.data && r2.data.setEndpointFeatures;
        const errs2 = (out2 && out2.errors) || r2.errors || [];
        if (!Array.isArray(errs2) || errs2.length === 0) {
          this.log.info(`[AlexaDuplex-Inbound] -> Alexa "${meta.displayName}": ${featureName}.${featureOperationName} (retry ok)`);
          return true;
        }
      }
      this.log.warn(`[AlexaDuplex-Inbound] Alexa GraphQL ${meta.displayName} ${featureName}.${featureOperationName} warning: ${JSON.stringify(errs[0])}`);
      return false;
    }
    this.log.info(`[AlexaDuplex-Inbound] -> Alexa "${meta.displayName}": ${featureName}.${featureOperationName}${instance ? ` (${instance})` : ''} ${payload ? JSON.stringify(payload) : ''}`);
    return true;
  }

  _applyGraphQlFeaturesToState(entry, features) {
    if (!Array.isArray(features) || !entry.svc) return;
    const C = this.api.hap.Characteristic;
    const { meta, state, svc } = entry;

    for (const f of features) {
      if (!f || !Array.isArray(f.properties)) continue;
      for (const p of f.properties) {
        if (!p) continue;
        if (p.__typename === 'Power' && p.powerStateValue) {
          state.on = p.powerStateValue === 'ON';
        } else if (p.__typename === 'Brightness' && typeof p.brightnessStateValue === 'number') {
          state.brightness = Math.max(0, Math.min(100, Math.round(p.brightnessStateValue)));
        } else if (p.__typename === 'ColorTemperature' && typeof p.colorTemperatureInKelvinStateValue === 'number' && p.colorTemperatureInKelvinStateValue > 0) {
          state.mired = Math.max(153, Math.min(454, Math.round(1000000 / p.colorTemperatureInKelvinStateValue)));
        } else if (p.__typename === 'Color' && p.colorStateValue) {
          if (typeof p.colorStateValue.hue === 'number') state.hue = p.colorStateValue.hue;
          if (typeof p.colorStateValue.saturation === 'number') {
            state.saturation = p.colorStateValue.saturation <= 1 ? Math.round(p.colorStateValue.saturation * 100) : Math.round(p.colorStateValue.saturation);
          }
        } else if (p.__typename === 'ThermostatMode' && p.thermostatModeValue) {
          state.thermoMode = String(p.thermostatModeValue).toUpperCase();
        } else if (p.__typename === 'Setpoint' && p.value && typeof p.value.value === 'number') {
          const v = p.value.scale === 'FAHRENHEIT' ? ((p.value.value - 32) * 5) / 9 : p.value.value;
          state.targetTempC = Math.max(16, Math.min(30, Math.round(v)));
        } else if (p.__typename === 'TemperatureSensor' && p.value && typeof p.value.value === 'number') {
          const v = p.value.scale === 'FAHRENHEIT' ? ((p.value.value - 32) * 5) / 9 : p.value.value;
          state.currentTempC = Number(v.toFixed(1));
        } else if (p.__typename === 'RangeValue' && f.instance === meta.fanSpeedInstance && p.rangeValue && typeof p.rangeValue.value === 'number') {
          const raw = p.rangeValue.value;
          const pct = Math.max(1, Math.min(100, Math.round((raw / Math.max(1, meta.fanMaxSpeed)) * 100)));
          state.fanSpeedPct = pct;
        } else if (p.__typename === 'ToggleState' && p.toggleStateValue) {
          if (f.instance === meta.oscInstance) state.swing = p.toggleStateValue === 'ON';
          if (f.instance === meta.autoInstance) state.autoFan = p.toggleStateValue === 'ON';
        }
      }
    }

    // Push silent UI updates to Apple HomeKit
    try {
      if (meta.hkKind === 'Thermostat') {
        svc.updateCharacteristic(C.CurrentTemperature, state.currentTempC);
        svc.updateCharacteristic(C.TargetTemperature, state.targetTempC);
        const curHc = !state.on || state.thermoMode === 'OFF'
          ? C.CurrentHeatingCoolingState.OFF
          : state.thermoMode === 'HEAT' ? C.CurrentHeatingCoolingState.HEAT : C.CurrentHeatingCoolingState.COOL;
        const tgtHc = !state.on || state.thermoMode === 'OFF'
          ? C.TargetHeatingCoolingState.OFF
          : state.thermoMode === 'HEAT' ? C.TargetHeatingCoolingState.HEAT
          : state.thermoMode === 'AUTO' ? C.TargetHeatingCoolingState.AUTO : C.TargetHeatingCoolingState.COOL;
        svc.updateCharacteristic(C.CurrentHeatingCoolingState, curHc);
        svc.updateCharacteristic(C.TargetHeatingCoolingState, tgtHc);
      } else if (meta.hkKind === 'Fanv2') {
        svc.updateCharacteristic(C.Active, state.on ? C.Active.ACTIVE : C.Active.INACTIVE);
        if (meta.fanSpeedInstance) svc.updateCharacteristic(C.RotationSpeed, state.on ? state.fanSpeedPct : 0);
        if (meta.oscInstance) svc.updateCharacteristic(C.SwingMode, state.swing ? C.SwingMode.SWING_ENABLED : C.SwingMode.SWING_DISABLED);
        if (meta.autoInstance) svc.updateCharacteristic(C.TargetFanState, state.autoFan ? C.TargetFanState.AUTO : C.TargetFanState.MANUAL);
      } else if (meta.hkKind === 'Lightbulb') {
        svc.updateCharacteristic(C.On, state.on);
        if (meta.hasBrightness) svc.updateCharacteristic(C.Brightness, state.brightness);
        if (meta.hasColor) {
          svc.updateCharacteristic(C.Hue, state.hue);
          svc.updateCharacteristic(C.Saturation, state.saturation);
        }
        if (meta.hasCct && (!meta.hasColor || state.saturation <= 5)) {
          svc.updateCharacteristic(C.ColorTemperature, state.mired);
        }
      } else {
        svc.updateCharacteristic(C.On, state.on);
        if (meta.hkKind === 'Outlet') svc.updateCharacteristic(C.OutletInUse, state.on);
      }
    } catch {
      // Ignore non-fatal cleanup error
    }
  }
}

module.exports = {
  AlexaInboundManager,
  INBOUND_MANUFACTURER,
  INBOUND_SERIAL_PREFIX,
  detectLanIpv4
};

