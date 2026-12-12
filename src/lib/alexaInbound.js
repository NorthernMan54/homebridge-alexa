'use strict';

const { Buffer } = require('buffer');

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

const FALLBACK_SNAPSHOT_JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

function fetchHttpsBuffer(urlStr, timeoutMs = 4500) {
  return new Promise((resolve) => {
    if (!urlStr || !/^https?:\/\//i.test(urlStr)) return resolve(FALLBACK_SNAPSHOT_JPG);
    const mod = urlStr.toLowerCase().startsWith('https') ? require('https') : require('http');
    let done = false;
    const finish = (buf) => {
      if (!done) {
        done = true;
        resolve(buf && buf.length > 32 ? buf : FALLBACK_SNAPSHOT_JPG);
      }
    };
    const timer = setTimeout(() => finish(FALLBACK_SNAPSHOT_JPG), timeoutMs);
    const req = mod.get(urlStr, (res) => {
      if (res.statusCode !== 200) {
        clearTimeout(timer);
        res.resume();
        return finish(FALLBACK_SNAPSHOT_JPG);
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        clearTimeout(timer);
        finish(Buffer.concat(chunks));
      });
    });
    req.on('error', () => {
      clearTimeout(timer);
      finish(FALLBACK_SNAPSHOT_JPG);
    });
  });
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


  /**
   * Auto-prune stale/orphaned Homebridge outbound skill ghosts & dead Room Group bindings
   * Prevents deleted sub-groups or renamed manufacturer IDs from breaking Alexa Room/Voice routing.
   */
  async _reconcileStaleOutboundGhosts(cloudItems) {
    if (this.config && this.config.autoPruneStaleGhosts === false) return;
    if (this._didOutboundGhostSweep) return;
    try {
      const outPath = path.join(path.dirname(this.authFile), 'alexa-outbound-inventory.json');
      if (!fs.existsSync(outPath)) return;
      const outData = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      const activeOutbound = Array.isArray(outData.outbound) ? outData.outbound : [];
      if (activeOutbound.length < 3) return; // safety guard: never prune if outbound discovery hasn't populated yet
      const activeIds = new Set(activeOutbound.map((o) => String(o.id || '').trim()).filter(Boolean));

      // Identify cloud endpoints generated by THIS Homebridge skill ("homebridge <Name> <Type>") whose base64 ID is no longer active
      const staleGhosts = [];
      for (const it of (cloudItems || [])) {
        const la = it.legacyAppliance || {};
        const desc = String(la.friendlyDescription || '').trim();
        const appId = String(la.applianceId || '');
        const m = appId.match(/_(Q0M6[A-Za-z0-9+/=]+)$/) || appId.match(/_([A-Za-z0-9+/=]{40,})$/);
        if (!desc.toLowerCase().startsWith('homebridge ') || !m) continue;
        const b64Id = m[1];
        // Exclude 3D Sandbox child bridges (0E:58:...) handled separately, only check main bridge stale ghosts
        let decoded = '';
        try { decoded = Buffer.from(b64Id, 'base64').toString('utf8'); } catch (_) {}
        if (!decoded.includes('-homebridge-')) continue;
        if (decoded.startsWith('0E:58:')) continue;
        if (!activeIds.has(b64Id)) {
          staleGhosts.push({
            name: (((it.friendlyNameObject || {}).value || {}).text) || la.friendlyName || b64Id.slice(0, 16),
            entityId: la.entityId || (String(it.id || '').replace('amzn1.alexa.endpoint.', '')),
            appId
          });
        }
      }
      this._didOutboundGhostSweep = true;
      if (staleGhosts.length === 0) return;

      const apiCall = (urlPath, method = 'GET', body = null) => new Promise((resolve) => {
        const flags = { method, headers: { 'Content-Type': 'application/json' } };
        if (body !== null) flags.data = JSON.stringify(body);
        this.alexa.httpsGet(true, urlPath, (err, res) => resolve({ err, res }), flags);
      });

      const deadAppIds = new Set(staleGhosts.map((g) => g.appId));
      const deadEntIds = new Set(staleGhosts.map((g) => g.entityId));

      // Strip dead references from Alexa SPACE / Room Groups first so room voice routing never stalls
      const grpResp = await apiCall('/api/phoenix/group', 'GET');
      const groups = (grpResp.res && grpResp.res.applianceGroups) || [];
      for (const g of groups) {
        const origApps = Array.isArray(g.applianceIds) ? g.applianceIds : [];
        const origChrs = Array.isArray(g.chrEndpoints) ? g.chrEndpoints : [];
        const nextApps = origApps.filter((id) => !deadAppIds.has(id));
        const nextChrs = origChrs.filter((c) => !deadEntIds.has(c && c.entityId));
        if (nextApps.length !== origApps.length || nextChrs.length !== origChrs.length) {
          await apiCall(`/api/phoenix/group/${encodeURIComponent(g.groupId)}`, 'PUT', Object.assign({}, g, { applianceIds: nextApps, chrEndpoints: nextChrs }));
          this.log.info(`[AlexaDuplex-Cleanup] Detached stale Homebridge ghost link(s) from Alexa Room Group "${g.name}"`);
        }
      }

      for (const sg of staleGhosts) {
        await apiCall(`/api/phoenix/appliance/${encodeURIComponent(sg.appId)}`, 'DELETE');
        if (sg.entityId) await apiCall(`/api/behaviors/entities/${encodeURIComponent(sg.entityId)}`, 'DELETE');
        this.log.info(`[AlexaDuplex-Cleanup] Auto-pruned stale Homebridge ghost "${sg.name}" (${sg.entityId}) from Amazon cloud`);
      }
    } catch (e) {
      this.log.debug(`[AlexaDuplex-Cleanup] Ghost sweep skipped: ${e.message}`);
    }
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

    // 2. Skip Virtual Rooms / Synthetic Groups
    if (/Virtual group for all|Virtual device\s*\((Room|Home)\)/i.test(desc)) {
      return { import: false, reason: 'vendor_virtual_room' };
    }
    if (primaryCat === 'GROUP' || primaryCat === 'SCENE_TRIGGER' || primaryCat === 'ACTIVITY_TRIGGER') {
      return { import: false, reason: 'group_or_scene' };
    }

    // 3. Skip Echo Voice Assistants, Speakers, TVs & Media Remotes (CAMERA & DOORBELL are imported!)
    const excludedCats = new Set(['ALEXA_VOICE_ENABLED', 'SPEAKERS', 'SPEAKER', 'TV', 'TELEVISION', 'REMOTE', 'WEARABLE', 'MOBILE_PHONE']);
    if (excludedCats.has(primaryCat)) {
      return { import: false, reason: `excluded_category:${primaryCat}` };
    }

    // 4. Inspect both legacyAppliance capabilities AND live GraphQL EndpointFeatures
    const caps = Array.isArray(la.capabilities) ? la.capabilities : [];
    const ifaces = new Set(caps.map((c) => c && c.interfaceName).filter(Boolean));
    const feats = Array.isArray(item.features) ? item.features : [];
    const featNames = new Set(feats.map((f) => f && f.name).filter(Boolean));
    const propTypes = new Set();
    let hasRadarOrUltrasonicPresence = false;
    for (const f of feats) {
      const fProps = (f && f.properties) || [];
      for (const p of fProps) {
        if (p && p.__typename) propTypes.add(p.__typename);
        if (p && p.__typename === 'DetectionTechnology' && p.detectionTechnologyValue && p.detectionTechnologyValue !== 'UNKNOWN') {
          hasRadarOrUltrasonicPresence = true;
        }
      }
    }

    const hasPower = ifaces.has('Alexa.PowerController') || featNames.has('power');
    const hasThermo = ifaces.has('Alexa.ThermostatController') || featNames.has('thermostat') || featNames.has('hvac');
    const hasLock = ifaces.has('Alexa.LockController') || featNames.has('lock') || featNames.has('customYaleDoorLock') || propTypes.has('Lock') || propTypes.has('CustomYaleLockState');
    const hasSecurityPanel = ifaces.has('Alexa.SecurityPanelController') || propTypes.has('ArmState') || propTypes.has('BurglaryAlarm');
    const hasDoorbell = primaryCat === 'DOORBELL' || ifaces.has('Alexa.DoorbellEventSource') || featNames.has('doorbell');
    const hasCamera = primaryCat === 'CAMERA' || hasDoorbell || ifaces.has('Alexa.RTCSessionController') || ifaces.has('Alexa.CameraStreamController') || featNames.has('rtcSession') || propTypes.has('Snapshot');
    const hasPresence =
      primaryCat === 'OCCUPANCY_SENSOR' ||
      ifaces.has('Alexa.OccupancySensor') ||
      featNames.has('objectDetection') ||
      hasRadarOrUltrasonicPresence ||
      /presence|mmwave|occupancy|human/i.test(`${rawName} ${desc}`);
    const hasMotion = primaryCat === 'MOTION_SENSOR' || ifaces.has('Alexa.MotionSensor') || featNames.has('motionSensor');
    const hasContact = primaryCat === 'CONTACT_SENSOR' || ifaces.has('Alexa.ContactSensor') || featNames.has('contactSensor') || propTypes.has('CustomYaleDoorState');
    const hasWaterAlarm = propTypes.has('WaterAlarm') || /leak|flood|water sensor/i.test(`${rawName} ${desc}`);
    const hasFireAlarm = propTypes.has('FireAlarm') || primaryCat === 'SMOKE_SENSOR';
    const hasCoAlarm = propTypes.has('CarbonMonoxideAlarm') || primaryCat === 'CARBON_MONOXIDE_SENSOR';
    const hasHumidity = propTypes.has('RelativeHumidity');
    const hasIlluminance = propTypes.has('Illuminance');
    const hasTempSensor = ifaces.has('Alexa.TemperatureSensor') || featNames.has('temperatureSensor') || propTypes.has('TemperatureSensor');
    const hasBattery = propTypes.has('Battery') || ifaces.has('Alexa.BatteryLevelSensor');

    const rangeCaps = caps.filter((c) => c && c.interfaceName === 'Alexa.RangeController');
    const blindRangeCap = rangeCaps.find((c) => /blind|shade|curtain|position|lift|open/i.test(String(c.instance || ''))) ||
      ((primaryCat === 'INTERIOR_BLIND' || primaryCat === 'EXTERIOR_BLIND') ? rangeCaps[0] : null);
    const hasBlind = primaryCat === 'INTERIOR_BLIND' || primaryCat === 'EXTERIOR_BLIND' || Boolean(blindRangeCap);
    const hasGarage = primaryCat === 'GARAGE_DOOR' || caps.some((c) => c && c.interfaceName === 'Alexa.ModeController' && /garage/i.test(String(c.instance || '')));
    const hasValve = primaryCat === 'VALVE' || primaryCat === 'SPRINKLER' || /sprinkler|irrigation|faucet|valve/i.test(`${primaryCat} ${desc}`);

    const anySupported = (
      hasPower || hasThermo || hasLock || hasSecurityPanel || hasDoorbell || hasCamera ||
      hasPresence || hasMotion || hasContact || hasWaterAlarm || hasFireAlarm || hasCoAlarm ||
      hasHumidity || hasIlluminance || hasTempSensor || hasBlind || hasGarage || hasValve
    );
    if (!anySupported) {
      return { import: false, reason: 'no_supported_smart_home_capability' };
    }

    let displayName = rawName.trim();
    if (/^light$/i.test(displayName) && /fan/i.test(desc)) {
      displayName = 'Fan Light';
    }
    if (/^bedroom$/i.test(displayName) && /HP04|dyson|purifier/i.test(`${desc} ${mfr} ${primaryCat}`)) {
      displayName = 'Bedroom Dyson';
    }

    const fanRangeCap = rangeCaps.find((c) => /fan|speed/i.test(String(c.instance || ''))) || null;
    const toggleCaps = caps.filter((c) => c && c.interfaceName === 'Alexa.ToggleController');
    const oscToggle = toggleCaps.find((c) => /oscillat/i.test(String(c.instance || ''))) || null;
    const autoToggle = toggleCaps.find((c) => /auto/i.test(String(c.instance || ''))) || null;
    const dirMode = caps.find((c) => c && c.interfaceName === 'Alexa.ModeController' && /direction/i.test(String(c.instance || ''))) || null;
    const garageMode = caps.find((c) => c && c.interfaceName === 'Alexa.ModeController') || null;

    let hkKind;
    if (hasDoorbell) {
      hkKind = 'Doorbell';
    } else if (hasCamera && this.config.inboundCameras !== false) {
      hkKind = 'Camera';
    } else if (hasLock) {
      hkKind = 'LockMechanism';
    } else if (hasSecurityPanel) {
      hkKind = 'SecuritySystem';
    } else if (hasGarage) {
      hkKind = 'GarageDoorOpener';
    } else if (hasBlind) {
      hkKind = 'WindowCovering';
    } else if (hasThermo || primaryCat === 'THERMOSTAT' || primaryCat === 'AIR_CONDITIONER') {
      hkKind = 'Thermostat';
    } else if (primaryCat === 'AIR_PURIFIER' || /purifier|HP04/i.test(`${primaryCat} ${desc}`)) {
      hkKind = 'AirPurifier';
    } else if (primaryCat === 'FAN' || fanRangeCap) {
      hkKind = 'Fanv2';
    } else if (hasValve) {
      hkKind = 'Valve';
    } else if (
      primaryCat === 'LIGHT' ||
      ifaces.has('Alexa.BrightnessController') ||
      ifaces.has('Alexa.ColorController') ||
      ifaces.has('Alexa.ColorTemperatureController') ||
      featNames.has('brightness') ||
      featNames.has('color') ||
      featNames.has('colorTemperature')
    ) {
      hkKind = 'Lightbulb';
    } else if (hasWaterAlarm) {
      hkKind = 'LeakSensor';
    } else if (hasFireAlarm) {
      hkKind = 'SmokeSensor';
    } else if (hasCoAlarm) {
      hkKind = 'CarbonMonoxideSensor';
    } else if (hasPresence && !hasPower) {
      hkKind = 'OccupancySensor';
    } else if (hasMotion && !hasPower) {
      hkKind = 'MotionSensor';
    } else if (hasContact && !hasPower) {
      hkKind = 'ContactSensor';
    } else if (hasHumidity && !hasPower && !hasTempSensor) {
      hkKind = 'HumiditySensor';
    } else if (hasIlluminance && !hasPower && !hasTempSensor) {
      hkKind = 'LightSensor';
    } else if (hasTempSensor && !hasPower) {
      hkKind = 'TemperatureSensor';
    } else if (primaryCat === 'SWITCH') {
      hkKind = 'Switch';
    } else {
      hkKind = 'Outlet';
    }

    const activeRangeCap = blindRangeCap || fanRangeCap;
    const rawMin = activeRangeCap && activeRangeCap.configuration && activeRangeCap.configuration.supportedRange
      ? activeRangeCap.configuration.supportedRange.minimumValue
      : undefined;
    const rawMax = activeRangeCap && activeRangeCap.configuration && activeRangeCap.configuration.supportedRange
      ? activeRangeCap.configuration.supportedRange.maximumValue
      : undefined;
    const minSpeed = rawMin !== undefined ? rawMin : 1;
    const maxSpeed = rawMax !== undefined ? rawMax : 100;

    const ovMap = (this.config && this.config.inboundOverrides && typeof this.config.inboundOverrides === 'object')
      ? this.config.inboundOverrides
      : {};
    const ov = ovMap[entityId] || ovMap[item.id || endpointId] || null;
    if (ov && ov.exclude === true) {
      return { import: false, reason: 'user_excluded_override', rawName, primaryCat, entityId };
    }
    if (ov && ov.hkKind && ov.hkKind !== 'Auto') {
      hkKind = String(ov.hkKind);
    }
    if (ov && ov.displayName && String(ov.displayName).trim()) {
      displayName = String(ov.displayName).trim();
    }

    const disabledCats = Array.isArray(this.config && this.config.inboundDisabledCategories)
      ? new Set(this.config.inboundDisabledCategories.map((c) => String(c).trim()))
      : new Set();
    const isSensorKind = /Sensor$/i.test(hkKind);
    if (disabledCats.has(hkKind) || (isSensorKind && disabledCats.has('Sensors'))) {
      return { import: false, reason: `disabled_category:${hkKind}`, rawName, primaryCat, entityId };
    }

    return {
      import: true,
      meta: {
        hasUserOverride: Boolean(ov && ((ov.hkKind && ov.hkKind !== 'Auto') || ov.displayName)),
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
        hasBrightness: ifaces.has('Alexa.BrightnessController') || featNames.has('brightness'),
        hasColor: ifaces.has('Alexa.ColorController') || featNames.has('color'),
        hasCct: ifaces.has('Alexa.ColorTemperatureController') || featNames.has('colorTemperature'),
        hasThermo,
        hasLock,
        hasYaleCustom: featNames.has('customYaleDoorLock') || propTypes.has('CustomYaleLockState'),
        hasSecurityPanel,
        hasDoorbell,
        hasCamera,
        hasPresence,
        hasMotion,
        hasContact,
        hasWaterAlarm,
        hasFireAlarm,
        hasCoAlarm,
        hasHumidity,
        hasIlluminance,
        hasTempSensor,
        hasBattery,
        fanSpeedInstance: fanRangeCap ? fanRangeCap.instance : null,
        blindInstance: blindRangeCap ? blindRangeCap.instance : null,
        garageModeInstance: garageMode ? garageMode.instance : null,
        fanMinSpeed: Number(minSpeed) || 0,
        fanMaxSpeed: Number(maxSpeed) || 100,
        oscInstance: oscToggle ? oscToggle.instance : null,
        autoInstance: autoToggle ? autoToggle.instance : null,
        dirInstance: dirMode ? dirMode.instance : null
      }
    };
  }

  async syncInventoryAndStates(isInitial = false) {
    // Comprehensive single-request GraphQL discovery + inline snapshot across all actionable FeatureProperty union types!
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
              __typename
              ... on Power { powerStateValue timeOfLastChange }
              ... on Brightness { brightnessStateValue }
              ... on Color { colorStateValue { hue saturation brightness } }
              ... on ColorTemperature { colorTemperatureInKelvinStateValue }
              ... on ThermostatMode { thermostatModeValue }
              ... on Setpoint { value { value scale } }
              ... on TemperatureSensor { value { value scale } }
              ... on RelativeHumidity { relativeHumidityValue { value } }
              ... on Illuminance { illuminanceValue { value } }
              ... on RangeValue { rangeValue { value } }
              ... on Percentage { percentageValue }
              ... on PowerLevel { powerLevelValue: name }
              ... on ToggleState { toggleStateValue }
              ... on Mode { modeValue { value } }
              ... on Lock { lockState }
              ... on DetectionState { detectionStateValue timeOfLastChange }
              ... on DetectionTechnology { detectionTechnologyValue }
              ... on Snapshot { snapshotValue { uri uriExpirationTime } }
              ... on Battery { batteryValue { levelPercentage } }
              ... on ArmState { armStateValue }
              ... on BurglaryAlarm { burglaryAlarmValue: name }
              ... on WaterAlarm { waterAlarmValue }
              ... on FireAlarm { fireAlarmValue }
              ... on CarbonMonoxideAlarm { carbonMonoxideAlarmValue }
              ... on HvacCoolerStage { hvacCoolerStageName: name }
              ... on HvacPrimaryHeaterStage { hvacHeaterStageName: name }
            }
          }
        }
      }
    }`;

    const pollStartedAt = Date.now();
    const res = await this.postGraphQL(query, undefined, 15000);
    const items = (((res || {}).data || {}).endpoints || {}).items;
    if (Array.isArray(items) && items.length > 0) { this._reconcileStaleOutboundGhosts(items).catch(() => {}); }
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
      this._applyGraphQlFeaturesToState(entry, item.features || [], pollStartedAt);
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
    this._buildAndWriteUiSnapshot(items, outboundIds);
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
        lastMutationAt: 0,
        settleUntil: 0,
        inFlightOps: 0,
        pendingSlots: new Set(),
        expected: null,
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

  _attachCompanionSensorsAndCamera(entry) {
    const S = this.api.hap.Service;
    const C = this.api.hap.Characteristic;
    const { accessory: acc, meta, state } = entry;

    const defaults = {
      lockState: 'LOCKED',
      positionPct: 100,
      doorOpen: false,
      armState: 'DISARMED',
      motionDetected: false,
      occupancyDetected: false,
      contactOpen: false,
      waterAlarm: false,
      fireAlarm: false,
      coAlarm: false,
      humidityPct: 50,
      lux: 100,
      batteryPct: 100,
      snapshotUri: '',
      lastDoorbellChange: ''
    };
    for (const k of Object.keys(defaults)) {
      if (state[k] === undefined) state[k] = defaults[k];
    }

    if (meta.hasMotion && meta.hkKind !== 'MotionSensor') {
      entry.motionSvc = acc.getService(S.MotionSensor) || acc.addService(S.MotionSensor, `${meta.displayName} Motion`);
      entry.motionSvc.getCharacteristic(C.MotionDetected).onGet(() => Boolean(state.motionDetected));
    }
    if (meta.hasPresence && meta.hkKind !== 'OccupancySensor') {
      entry.occupancySvc = acc.getService(S.OccupancySensor) || acc.addService(S.OccupancySensor, `${meta.displayName} Presence`);
      entry.occupancySvc.getCharacteristic(C.OccupancyDetected).onGet(() =>
        state.occupancyDetected ? C.OccupancyDetected.OCCUPANCY_DETECTED : C.OccupancyDetected.OCCUPANCY_NOT_DETECTED
      );
    }
    if (meta.hasContact && meta.hkKind !== 'ContactSensor') {
      entry.contactSvc = acc.getService(S.ContactSensor) || acc.addService(S.ContactSensor, `${meta.displayName} Contact`);
      entry.contactSvc.getCharacteristic(C.ContactSensorState).onGet(() =>
        state.contactOpen ? C.ContactSensorState.CONTACT_NOT_DETECTED : C.ContactSensorState.CONTACT_DETECTED
      );
    }
    if (meta.hasHumidity && meta.hkKind !== 'HumiditySensor') {
      entry.humiditySvc = acc.getService(S.HumiditySensor) || acc.addService(S.HumiditySensor, `${meta.displayName} Humidity`);
      entry.humiditySvc.getCharacteristic(C.CurrentRelativeHumidity).onGet(() => state.humidityPct);
    }
    if (meta.hasBattery && S.Battery) {
      entry.batterySvc = acc.getService(S.Battery) || acc.addService(S.Battery, `${meta.displayName} Battery`);
      entry.batterySvc.getCharacteristic(C.BatteryLevel).onGet(() => state.batteryPct);
      entry.batterySvc.getCharacteristic(C.StatusLowBattery).onGet(() =>
        state.batteryPct <= 20 ? C.StatusLowBattery.BATTERY_LEVEL_LOW : C.StatusLowBattery.BATTERY_LEVEL_NORMAL
      );
    }
    if ((meta.hkKind === 'Camera' || meta.hkKind === 'Doorbell') && this.api.hap.CameraController && !entry.cameraCtrl) {
      try {
        const delegate = {
          handleSnapshotRequest: async (_req, callback) => {
            const buf = await fetchHttpsBuffer(state.snapshotUri);
            callback(undefined, buf);
          },
          prepareStream: (_req, callback) => callback(new Error('Snapshot-only delegate')),
          handleStreamRequest: () => {}
        };
        entry.cameraCtrl = new this.api.hap.CameraController({
          cameraStreamCount: 2,
          delegate,
          streamingOptions: {
            supportedCryptoSuites: [this.api.hap.SRTPCryptoSuites ? this.api.hap.SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80 : 0],
            video: {
              resolutions: [[1280, 720, 15], [640, 360, 15]],
              codec: { profiles: [0], levels: [0] }
            }
          }
        });
        acc.configureController(entry.cameraCtrl);
      } catch {
        // Safe fallback under unit-test mocks without full CameraController
      }
    }
  }

  _bindHomeKitService(entry) {
    if (entry.bound) return;
    entry.bound = true;

    const S = this.api.hap.Service;
    const C = this.api.hap.Characteristic;
    const { accessory: acc, meta, state } = entry;
    this._attachCompanionSensorsAndCamera(entry);

    if (meta.hkKind === 'Doorbell') {
      const svc = acc.getService(S.Doorbell) || acc.addService(S.Doorbell, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.ProgrammableSwitchEvent).onGet(() => null);
      return;
    }

    if (meta.hkKind === 'Camera') {
      entry.svc = entry.motionSvc || entry.occupancySvc || acc.getService(S.MotionSensor) || acc.addService(S.MotionSensor, meta.displayName);
      if (!entry.motionSvc) {
        entry.svc.getCharacteristic(C.MotionDetected).onGet(() => Boolean(state.motionDetected));
      }
      return;
    }

    if (meta.hkKind === 'LockMechanism') {
      const svc = acc.getService(S.LockMechanism) || acc.addService(S.LockMechanism, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.LockCurrentState).onGet(() =>
        state.lockState === 'JAMMED' ? C.LockCurrentState.JAMMED
          : state.lockState === 'UNLOCKED' ? C.LockCurrentState.UNSECURED : C.LockCurrentState.SECURED
      );
      svc.getCharacteristic(C.LockTargetState)
        .onGet(() => (state.lockState === 'UNLOCKED' ? C.LockTargetState.UNSECURED : C.LockTargetState.SECURED))
        .onSet((val) => {
          const wantLock = Number(val) === C.LockTargetState.SECURED;
          state.lockState = wantLock ? 'LOCKED' : 'UNLOCKED';
          svc.updateCharacteristic(C.LockCurrentState, wantLock ? C.LockCurrentState.SECURED : C.LockCurrentState.UNSECURED);
          const fName = meta.hasYaleCustom ? 'customYaleDoorLock' : 'lock';
          const opName = meta.hasYaleCustom ? (wantLock ? 'lockDoor' : 'unlockDoor') : (wantLock ? 'lock' : 'unlock');
          this._scheduleControl(meta.entityId, 'lock', () => this._sendFeatureOp(meta, fName, opName));
        });
      return;
    }

    if (meta.hkKind === 'WindowCovering') {
      const svc = acc.getService(S.WindowCovering) || acc.addService(S.WindowCovering, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.CurrentPosition).onGet(() => state.positionPct);
      svc.getCharacteristic(C.PositionState).onGet(() => C.PositionState.STOPPED);
      svc.getCharacteristic(C.TargetPosition)
        .onGet(() => state.positionPct)
        .onSet((val) => {
          const pct = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
          state.positionPct = pct;
          svc.updateCharacteristic(C.CurrentPosition, pct);
          this._scheduleControl(meta.entityId, 'blind_pos', () => {
            if (meta.blindInstance) {
              const span = Math.max(1, meta.fanMaxSpeed - meta.fanMinSpeed);
              const rawVal = Math.round(meta.fanMinSpeed + (pct / 100) * span);
              return this._sendFeatureOp(meta, 'range', 'setRangeValue', meta.blindInstance, { rangeValue: rawVal });
            }
            return this._sendFeatureOp(meta, 'percentage', 'setPercentage', null, { percentage: pct });
          });
        });
      return;
    }

    if (meta.hkKind === 'GarageDoorOpener') {
      const svc = acc.getService(S.GarageDoorOpener) || acc.addService(S.GarageDoorOpener, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.ObstructionDetected).onGet(() => false);
      svc.getCharacteristic(C.CurrentDoorState).onGet(() =>
        state.doorOpen ? C.CurrentDoorState.OPEN : C.CurrentDoorState.CLOSED
      );
      svc.getCharacteristic(C.TargetDoorState)
        .onGet(() => (state.doorOpen ? C.TargetDoorState.OPEN : C.TargetDoorState.CLOSED))
        .onSet((val) => {
          const wantOpen = Number(val) === C.TargetDoorState.OPEN;
          state.doorOpen = wantOpen;
          svc.updateCharacteristic(C.CurrentDoorState, wantOpen ? C.CurrentDoorState.OPEN : C.CurrentDoorState.CLOSED);
          this._scheduleControl(meta.entityId, 'garage', () => {
            if (meta.garageModeInstance) {
              return this._sendFeatureOp(meta, 'mode', 'setMode', meta.garageModeInstance, { mode: wantOpen ? 'GarageDoorPosition.Open' : 'GarageDoorPosition.Closed' });
            }
            return this._sendFeatureOp(meta, 'power', wantOpen ? 'turnOn' : 'turnOff');
          });
        });
      return;
    }

    if (meta.hkKind === 'SecuritySystem') {
      const svc = acc.getService(S.SecuritySystem) || acc.addService(S.SecuritySystem, meta.displayName);
      entry.svc = svc;
      const mapArm = (s, T) => {
        if (s === 'ARMED_STAY') return T.STAY_ARM;
        if (s === 'ARMED_AWAY') return T.AWAY_ARM;
        if (s === 'ARMED_NIGHT') return T.NIGHT_ARM;
        return T.DISARMED !== undefined ? T.DISARMED : T.DISARM;
      };
      svc.getCharacteristic(C.SecuritySystemCurrentState).onGet(() => mapArm(state.armState, C.SecuritySystemCurrentState));
      svc.getCharacteristic(C.SecuritySystemTargetState)
        .onGet(() => mapArm(state.armState, C.SecuritySystemTargetState))
        .onSet((val) => {
          const n = Number(val);
          state.armState =
            n === C.SecuritySystemTargetState.STAY_ARM ? 'ARMED_STAY'
              : n === C.SecuritySystemTargetState.AWAY_ARM ? 'ARMED_AWAY'
              : n === C.SecuritySystemTargetState.NIGHT_ARM ? 'ARMED_NIGHT' : 'DISARMED';
          svc.updateCharacteristic(C.SecuritySystemCurrentState, mapArm(state.armState, C.SecuritySystemCurrentState));
        });
      return;
    }

    if (meta.hkKind === 'AirPurifier') {
      const svc = acc.getService(S.AirPurifier) || acc.addService(S.AirPurifier, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.Active)
        .onGet(() => (state.on ? C.Active.ACTIVE : C.Active.INACTIVE))
        .onSet((val) => {
          state.on = Number(val) === C.Active.ACTIVE;
          svc.updateCharacteristic(C.CurrentAirPurifierState, state.on ? C.CurrentAirPurifierState.PURIFYING_AIR : C.CurrentAirPurifierState.INACTIVE);
          this._scheduleControl(meta.entityId, 'power', () => this._sendFeatureOp(meta, 'power', state.on ? 'turnOn' : 'turnOff'));
        });
      svc.getCharacteristic(C.CurrentAirPurifierState).onGet(() =>
        state.on ? C.CurrentAirPurifierState.PURIFYING_AIR : C.CurrentAirPurifierState.INACTIVE
      );
      svc.getCharacteristic(C.TargetAirPurifierState)
        .onGet(() => (state.autoFan ? C.TargetAirPurifierState.AUTO : C.TargetAirPurifierState.MANUAL))
        .onSet((val) => {
          state.autoFan = Number(val) === C.TargetAirPurifierState.AUTO;
          if (meta.autoInstance) {
            this._scheduleControl(meta.entityId, 'autofan', () =>
              this._sendFeatureOp(meta, 'toggle', state.autoFan ? 'turnOn' : 'turnOff', meta.autoInstance)
            );
          }
        });
      if (meta.fanSpeedInstance) {
        const discreteMinStep = meta.fanMaxSpeed <= 12 ? Math.max(1, Math.floor(100 / Math.max(1, meta.fanMaxSpeed))) : 1;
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
            const rawStep = Math.max(meta.fanMinSpeed, Math.min(meta.fanMaxSpeed, Math.round(meta.fanMinSpeed + (pct / 100) * span)));
            this._scheduleControl(meta.entityId, 'fan_speed', async () => {
              await this._sendFeatureOp(meta, 'power', 'turnOn');
              await this._sendFeatureOp(meta, 'range', 'setRangeValue', meta.fanSpeedInstance, { rangeValue: rawStep });
            });
          });
      }
      if (meta.oscInstance) {
        svc.getCharacteristic(C.SwingMode)
          .onGet(() => (state.swing ? C.SwingMode.SWING_ENABLED : C.SwingMode.SWING_DISABLED))
          .onSet((val) => {
            state.swing = Number(val) === C.SwingMode.SWING_ENABLED;
            this._scheduleControl(meta.entityId, 'osc', () =>
              this._sendFeatureOp(meta, 'toggle', state.swing ? 'turnOn' : 'turnOff', meta.oscInstance)
            );
          });
      }
      return;
    }

    if (meta.hkKind === 'Valve') {
      const svc = acc.getService(S.Valve) || acc.addService(S.Valve, meta.displayName);
      entry.svc = svc;
      svc.setCharacteristic(C.ValveType, C.ValveType.IRRIGATION);
      svc.getCharacteristic(C.Active)
        .onGet(() => (state.on ? C.Active.ACTIVE : C.Active.INACTIVE))
        .onSet((val) => {
          state.on = Number(val) === C.Active.ACTIVE;
          svc.updateCharacteristic(C.InUse, state.on ? C.InUse.IN_USE : C.InUse.NOT_IN_USE);
          this._scheduleControl(meta.entityId, 'power', () => this._sendFeatureOp(meta, 'power', state.on ? 'turnOn' : 'turnOff'));
        });
      svc.getCharacteristic(C.InUse).onGet(() => (state.on ? C.InUse.IN_USE : C.InUse.NOT_IN_USE));
      return;
    }

    if (meta.hkKind === 'OccupancySensor') {
      const svc = acc.getService(S.OccupancySensor) || acc.addService(S.OccupancySensor, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.OccupancyDetected).onGet(() =>
        state.occupancyDetected ? C.OccupancyDetected.OCCUPANCY_DETECTED : C.OccupancyDetected.OCCUPANCY_NOT_DETECTED
      );
      return;
    }

    if (meta.hkKind === 'MotionSensor') {
      const svc = acc.getService(S.MotionSensor) || acc.addService(S.MotionSensor, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.MotionDetected).onGet(() => Boolean(state.motionDetected));
      return;
    }

    if (meta.hkKind === 'ContactSensor') {
      const svc = acc.getService(S.ContactSensor) || acc.addService(S.ContactSensor, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.ContactSensorState).onGet(() =>
        state.contactOpen ? C.ContactSensorState.CONTACT_NOT_DETECTED : C.ContactSensorState.CONTACT_DETECTED
      );
      return;
    }

    if (meta.hkKind === 'LeakSensor') {
      const svc = acc.getService(S.LeakSensor) || acc.addService(S.LeakSensor, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.LeakDetected).onGet(() =>
        state.waterAlarm ? C.LeakDetected.LEAK_DETECTED : C.LeakDetected.LEAK_NOT_DETECTED
      );
      return;
    }

    if (meta.hkKind === 'SmokeSensor') {
      const svc = acc.getService(S.SmokeSensor) || acc.addService(S.SmokeSensor, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.SmokeDetected).onGet(() =>
        state.fireAlarm ? C.SmokeDetected.SMOKE_DETECTED : C.SmokeDetected.SMOKE_NOT_DETECTED
      );
      return;
    }

    if (meta.hkKind === 'CarbonMonoxideSensor') {
      const svc = acc.getService(S.CarbonMonoxideSensor) || acc.addService(S.CarbonMonoxideSensor, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.CarbonMonoxideDetected).onGet(() =>
        state.coAlarm ? C.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL : C.CarbonMonoxideDetected.CO_LEVELS_NORMAL
      );
      return;
    }

    if (meta.hkKind === 'HumiditySensor') {
      const svc = acc.getService(S.HumiditySensor) || acc.addService(S.HumiditySensor, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.CurrentRelativeHumidity).onGet(() => state.humidityPct);
      return;
    }

    if (meta.hkKind === 'LightSensor') {
      const svc = acc.getService(S.LightSensor) || acc.addService(S.LightSensor, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.CurrentAmbientLightLevel).onGet(() => Math.max(0.0001, Number(state.lux) || 0.0001));
      return;
    }

    if (meta.hkKind === 'TemperatureSensor') {
      const svc = acc.getService(S.TemperatureSensor) || acc.addService(S.TemperatureSensor, meta.displayName);
      entry.svc = svc;
      svc.getCharacteristic(C.CurrentTemperature).onGet(() => state.currentTempC);
      return;
    }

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
            if (meta.hasColor) svc.updateCharacteristic(C.Saturation, 0);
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

  _markEntityMutation(entry) {
    if (!entry) return;
    entry.lastMutationAt = Date.now();
    entry.expected = {
      on: entry.state.on,
      brightness: entry.state.brightness,
      fanSpeedPct: entry.state.fanSpeedPct,
      positionPct: entry.state.positionPct,
      targetTempC: entry.state.targetTempC,
      thermoMode: entry.state.thermoMode,
      lockState: entry.state.lockState,
      doorOpen: entry.state.doorOpen
    };
  }

  _hasPollConverged(entry, candidate) {
    const exp = entry && entry.expected;
    if (!exp) return true;
    const kind = entry.meta && entry.meta.hkKind;
    if (kind === 'Lightbulb') {
      if (Boolean(candidate.on) !== Boolean(exp.on)) return false;
      if (exp.on && entry.meta.hasBrightness && Math.abs((candidate.brightness ?? 100) - (exp.brightness ?? 100)) > 2) {
        return false;
      }
      return true;
    }
    if (kind === 'Fanv2' || kind === 'AirPurifier') {
      if (Boolean(candidate.on) !== Boolean(exp.on)) return false;
      if (exp.on && entry.meta.fanSpeedInstance && Math.abs((candidate.fanSpeedPct ?? 0) - (exp.fanSpeedPct ?? 0)) > 4) {
        return false;
      }
      return true;
    }
    if (kind === 'WindowCovering') {
      return Math.abs((candidate.positionPct ?? 0) - (exp.positionPct ?? 0)) <= 3;
    }
    if (kind === 'Thermostat') {
      return Boolean(candidate.on) === Boolean(exp.on) && Math.abs((candidate.targetTempC ?? 22) - (exp.targetTempC ?? 22)) <= 1;
    }
    if (kind === 'LockMechanism') {
      return candidate.lockState === exp.lockState;
    }
    if (kind === 'GarageDoorOpener') {
      return Boolean(candidate.doorOpen) === Boolean(exp.doorOpen);
    }
    return Boolean(candidate.on) === Boolean(exp.on);
  }

  _scheduleControl(entityId, slot, fn, delayMs = 240) {
    const key = `${entityId}:${slot}`;
    const entry = this.managedEntities.get(entityId);
    if (entry) {
      if (!entry.pendingSlots) entry.pendingSlots = new Set();
      entry.pendingSlots.add(slot);
      this._markEntityMutation(entry);
    }
    if (this.coalesceTimers.has(key)) clearTimeout(this.coalesceTimers.get(key));
    this.coalesceTimers.set(
      key,
      setTimeout(async () => {
        this.coalesceTimers.delete(key);
        if (entry) {
          entry.pendingSlots.delete(slot);
          entry.inFlightOps = (entry.inFlightOps || 0) + 1;
          this._markEntityMutation(entry);
        }
        try {
          await fn();
        } catch (e) {
          this.log.warn(`[AlexaDuplex-Inbound] Command error (${key}): ${e.message}`);
        } finally {
          if (entry) {
            entry.inFlightOps = Math.max(0, (entry.inFlightOps || 1) - 1);
            const now = Date.now();
            entry.lastMutationAt = now;
            entry.settleUntil = now + 1200; // 1.2s post-ACK max settle; releases at 0ms on convergence match
            this._markEntityMutation(entry);
          }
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

  _applyGraphQlFeaturesToState(entry, features, pollStartedAt = Date.now()) {
    if (!Array.isArray(features) || !entry.svc) return;
    const C = this.api.hap.Characteristic;
    const { meta, svc } = entry;

    // 1. Discard stale polls that started before the latest local mutation, or while a write is actively queued/in-flight
    const hasPendingOrInFlight = (entry.pendingSlots && entry.pendingSlots.size > 0) || (entry.inFlightOps || 0) > 0;
    const isPreMutationPoll = (entry.lastMutationAt || 0) > 0 && pollStartedAt < entry.lastMutationAt;
    if (hasPendingOrInFlight || isPreMutationPoll) {
      return;
    }

    // Parse incoming poll into a candidate clone first so we can check post-ACK convergence without clobbering state
    const inSettleWindow = Date.now() < (entry.settleUntil || 0);
    const state = inSettleWindow ? Object.assign({}, entry.state) : entry.state;
    let doorbellRang = false;

    for (const f of features) {
      if (!f || !Array.isArray(f.properties)) continue;
      const fname = String(f.name || '');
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
        } else if (p.__typename === 'RelativeHumidity' && p.relativeHumidityValue && typeof p.relativeHumidityValue.value === 'number') {
          state.humidityPct = Math.max(0, Math.min(100, Math.round(p.relativeHumidityValue.value)));
        } else if (p.__typename === 'Illuminance' && p.illuminanceValue && typeof p.illuminanceValue.value === 'number') {
          state.lux = Math.max(0.0001, Number(p.illuminanceValue.value));
        } else if (p.__typename === 'RangeValue' && p.rangeValue && typeof p.rangeValue.value === 'number') {
          const raw = p.rangeValue.value;
          const pct = Math.max(0, Math.min(100, Math.round((raw / Math.max(1, meta.fanMaxSpeed)) * 100)));
          if (f.instance === meta.blindInstance || meta.hkKind === 'WindowCovering') {
            state.positionPct = pct;
          } else if (f.instance === meta.fanSpeedInstance) {
            state.fanSpeedPct = Math.max(1, pct);
          }
        } else if (p.__typename === 'Percentage' && typeof p.percentageValue === 'number') {
          state.positionPct = Math.max(0, Math.min(100, Math.round(p.percentageValue)));
        } else if (p.__typename === 'ToggleState' && p.toggleStateValue) {
          if (f.instance === meta.oscInstance) state.swing = p.toggleStateValue === 'ON';
          if (f.instance === meta.autoInstance) state.autoFan = p.toggleStateValue === 'ON';
        } else if (p.__typename === 'Mode' && p.modeValue && p.modeValue.value) {
          if (meta.hkKind === 'GarageDoorOpener') {
            state.doorOpen = /open/i.test(String(p.modeValue.value));
          }
        } else if (p.__typename === 'Lock' && p.lockState) {
          state.lockState = String(p.lockState).toUpperCase();
        } else if (p.__typename === 'DetectionState' && p.detectionStateValue) {
          const detected = p.detectionStateValue === 'DETECTED';
          if (fname === 'contactSensor' || meta.hkKind === 'ContactSensor') {
            state.contactOpen = detected;
          } else if (fname === 'objectDetection' || meta.hkKind === 'OccupancySensor') {
            state.occupancyDetected = detected;
          } else {
            state.motionDetected = detected;
            if (meta.hasPresence && !fname) state.occupancyDetected = detected;
          }
        } else if (p.__typename === 'Snapshot' && p.snapshotValue && p.snapshotValue.uri) {
          state.snapshotUri = p.snapshotValue.uri;
        } else if (p.__typename === 'Battery' && p.batteryValue && typeof p.batteryValue.levelPercentage === 'number') {
          state.batteryPct = Math.max(0, Math.min(100, Math.round(p.batteryValue.levelPercentage)));
        } else if (p.__typename === 'ArmState' && p.armStateValue) {
          state.armState = String(p.armStateValue).toUpperCase();
        } else if (p.__typename === 'WaterAlarm' && p.waterAlarmValue) {
          state.waterAlarm = p.waterAlarmValue === 'ALARM';
        } else if (p.__typename === 'FireAlarm' && p.fireAlarmValue) {
          state.fireAlarm = p.fireAlarmValue === 'ALARM';
        } else if (p.__typename === 'CarbonMonoxideAlarm' && p.carbonMonoxideAlarmValue) {
          state.coAlarm = p.carbonMonoxideAlarmValue === 'ALARM';
        }

        if (fname === 'doorbell' && p.timeOfLastChange) {
          if (state.lastDoorbellChange && state.lastDoorbellChange !== p.timeOfLastChange) {
            doorbellRang = true;
          }
          state.lastDoorbellChange = p.timeOfLastChange;
        }
      }
    }

    if (inSettleWindow) {
      if (!this._hasPollConverged(entry, state)) {
        // Amazon GraphQL cache still returning pre-ACK snapshot inside 1.2s settle window; skip bounce!
        return;
      }
      // Poll converged early -> release settle window immediately (0ms leftover lock) and commit state!
      entry.settleUntil = 0;
      entry.expected = null;
      Object.assign(entry.state, state);
    }

    try {
      if (entry.motionSvc) entry.motionSvc.updateCharacteristic(C.MotionDetected, Boolean(state.motionDetected));
      if (entry.occupancySvc) {
        entry.occupancySvc.updateCharacteristic(
          C.OccupancyDetected,
          state.occupancyDetected ? C.OccupancyDetected.OCCUPANCY_DETECTED : C.OccupancyDetected.OCCUPANCY_NOT_DETECTED
        );
      }
      if (entry.contactSvc) {
        entry.contactSvc.updateCharacteristic(
          C.ContactSensorState,
          state.contactOpen ? C.ContactSensorState.CONTACT_NOT_DETECTED : C.ContactSensorState.CONTACT_DETECTED
        );
      }
      if (entry.humiditySvc) entry.humiditySvc.updateCharacteristic(C.CurrentRelativeHumidity, state.humidityPct);
      if (entry.batterySvc) {
        entry.batterySvc.updateCharacteristic(C.BatteryLevel, state.batteryPct);
        entry.batterySvc.updateCharacteristic(
          C.StatusLowBattery,
          state.batteryPct <= 20 ? C.StatusLowBattery.BATTERY_LEVEL_LOW : C.StatusLowBattery.BATTERY_LEVEL_NORMAL
        );
      }

      if (meta.hkKind === 'Doorbell') {
        if (doorbellRang) {
          svc.updateCharacteristic(C.ProgrammableSwitchEvent, C.ProgrammableSwitchEvent.SINGLE_PRESS);
        }
      } else if (meta.hkKind === 'Camera') {
        // Companion sensors & CameraController handle snapshots and motion/presence events
      } else if (meta.hkKind === 'LockMechanism') {
        const cur = state.lockState === 'JAMMED' ? C.LockCurrentState.JAMMED
          : state.lockState === 'UNLOCKED' ? C.LockCurrentState.UNSECURED : C.LockCurrentState.SECURED;
        svc.updateCharacteristic(C.LockCurrentState, cur);
        svc.updateCharacteristic(C.LockTargetState, state.lockState === 'UNLOCKED' ? C.LockTargetState.UNSECURED : C.LockTargetState.SECURED);
      } else if (meta.hkKind === 'WindowCovering') {
        svc.updateCharacteristic(C.CurrentPosition, state.positionPct);
        svc.updateCharacteristic(C.TargetPosition, state.positionPct);
      } else if (meta.hkKind === 'GarageDoorOpener') {
        svc.updateCharacteristic(C.CurrentDoorState, state.doorOpen ? C.CurrentDoorState.OPEN : C.CurrentDoorState.CLOSED);
        svc.updateCharacteristic(C.TargetDoorState, state.doorOpen ? C.TargetDoorState.OPEN : C.TargetDoorState.CLOSED);
      } else if (meta.hkKind === 'SecuritySystem') {
        const cur = state.armState === 'ARMED_STAY' ? C.SecuritySystemCurrentState.STAY_ARM
          : state.armState === 'ARMED_AWAY' ? C.SecuritySystemCurrentState.AWAY_ARM
          : state.armState === 'ARMED_NIGHT' ? C.SecuritySystemCurrentState.NIGHT_ARM
          : C.SecuritySystemCurrentState.DISARMED;
        svc.updateCharacteristic(C.SecuritySystemCurrentState, cur);
      } else if (meta.hkKind === 'AirPurifier') {
        svc.updateCharacteristic(C.Active, state.on ? C.Active.ACTIVE : C.Active.INACTIVE);
        svc.updateCharacteristic(C.CurrentAirPurifierState, state.on ? C.CurrentAirPurifierState.PURIFYING_AIR : C.CurrentAirPurifierState.INACTIVE);
        svc.updateCharacteristic(C.TargetAirPurifierState, state.autoFan ? C.TargetAirPurifierState.AUTO : C.TargetAirPurifierState.MANUAL);
        if (meta.fanSpeedInstance) svc.updateCharacteristic(C.RotationSpeed, state.on ? state.fanSpeedPct : 0);
        if (meta.oscInstance) svc.updateCharacteristic(C.SwingMode, state.swing ? C.SwingMode.SWING_ENABLED : C.SwingMode.SWING_DISABLED);
      } else if (meta.hkKind === 'Valve') {
        svc.updateCharacteristic(C.Active, state.on ? C.Active.ACTIVE : C.Active.INACTIVE);
        svc.updateCharacteristic(C.InUse, state.on ? C.InUse.IN_USE : C.InUse.NOT_IN_USE);
      } else if (meta.hkKind === 'OccupancySensor') {
        svc.updateCharacteristic(C.OccupancyDetected, state.occupancyDetected ? C.OccupancyDetected.OCCUPANCY_DETECTED : C.OccupancyDetected.OCCUPANCY_NOT_DETECTED);
      } else if (meta.hkKind === 'MotionSensor') {
        svc.updateCharacteristic(C.MotionDetected, Boolean(state.motionDetected));
      } else if (meta.hkKind === 'ContactSensor') {
        svc.updateCharacteristic(C.ContactSensorState, state.contactOpen ? C.ContactSensorState.CONTACT_NOT_DETECTED : C.ContactSensorState.CONTACT_DETECTED);
      } else if (meta.hkKind === 'LeakSensor') {
        svc.updateCharacteristic(C.LeakDetected, state.waterAlarm ? C.LeakDetected.LEAK_DETECTED : C.LeakDetected.LEAK_NOT_DETECTED);
      } else if (meta.hkKind === 'SmokeSensor') {
        svc.updateCharacteristic(C.SmokeDetected, state.fireAlarm ? C.SmokeDetected.SMOKE_DETECTED : C.SmokeDetected.SMOKE_NOT_DETECTED);
      } else if (meta.hkKind === 'CarbonMonoxideSensor') {
        svc.updateCharacteristic(C.CarbonMonoxideDetected, state.coAlarm ? C.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL : C.CarbonMonoxideDetected.CO_LEVELS_NORMAL);
      } else if (meta.hkKind === 'HumiditySensor') {
        svc.updateCharacteristic(C.CurrentRelativeHumidity, state.humidityPct);
      } else if (meta.hkKind === 'LightSensor') {
        svc.updateCharacteristic(C.CurrentAmbientLightLevel, Math.max(0.0001, Number(state.lux) || 0.0001));
      } else if (meta.hkKind === 'TemperatureSensor') {
        svc.updateCharacteristic(C.CurrentTemperature, state.currentTempC);
      } else if (meta.hkKind === 'Thermostat') {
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
      // Ignore non-fatal characteristic cleanup error
    }
  }

  _buildAndWriteUiSnapshot(items, outboundIds) {
    try {
      const uiInbound = [];
      const uiFiltered = [];
      for (const item of (items || [])) {
        const verdict = this._shouldImportEndpoint(item, outboundIds);
        if (!verdict.import) {
          const fName = (item.friendlyNameObject && item.friendlyNameObject.value && item.friendlyNameObject.value.text) ||
            (item.legacyAppliance && item.legacyAppliance.friendlyName) || '';
          const fCat = (item.displayCategories && item.displayCategories.primary && item.displayCategories.primary.value) || 'OTHER';
          const fId = (item.legacyAppliance && item.legacyAppliance.entityId) || item.id || '';
          if (fName) {
            uiFiltered.push({ id: fId, name: fName, sourceType: fCat, reason: verdict.reason });
          }
        } else {
          const m = verdict.meta;
          uiInbound.push({
            id: m.entityId,
            endpointId: m.endpointId,
            rawName: m.rawName,
            displayName: m.displayName,
            manufacturer: m.manufacturer,
            sourceType: m.primaryCat,
            hkKind: m.hkKind,
            hasUserOverride: Boolean(m.hasUserOverride),
            caps: [
              m.hasColor ? 'RGB' : null,
              m.hasCct ? 'CCT' : null,
              m.hasBrightness ? 'Dimmer' : null,
              m.hasThermo ? 'HVAC' : null,
              m.fanSpeedInstance ? 'Multi-Speed' : null,
              m.hasMotion ? 'Motion' : null,
              m.hasPresence ? 'Presence' : null,
              m.hasCamera ? 'Snapshot' : null,
              m.hasBattery ? 'Battery' : null
            ].filter(Boolean)
          });
        }
      }
      const invPath = path.join(path.dirname(this.authFile), 'alexa-duplex-inventory.json');
      fs.mkdirSync(path.dirname(invPath), { recursive: true });
      fs.writeFileSync(invPath, JSON.stringify({
        updatedAt: new Date().toISOString(),
        outboundCount: outboundIds ? outboundIds.size : 0,
        inbound: uiInbound,
        filtered: uiFiltered
      }, null, 2));
    } catch {
      // Ignore non-fatal UI snapshot write error
    }
  }
}

module.exports = {
  AlexaInboundManager,
  INBOUND_MANUFACTURER,
  INBOUND_SERIAL_PREFIX,
  detectLanIpv4
};

