/* global Buffer */
'use strict';
/* [HAP_CAMERA_CONTROLLER_BRIDGE_V1] */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const FALLBACK_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');


const http = require('http');
const EventEmitter = require('events');
const SHOWCASE_HTML = require('./showcase3dHtml');

const PLUGIN_NAME = 'homebridge-alexa';
const SHOWCASE_PLATFORM_NAME = 'Alexa3DShowcase';

const DEFAULT_ASH_21_DEVICES = [
  { id: 'alx_rgb_cove',    name: 'ASH Lounge Light',      room: 'Living Room', kind: 'rgb_light',       hapService: 'Lightbulb',            on: true, bri: 85, hue: 195, sat: 70, pos3d: [-3.8, 2.2, -0.4] },
  { id: 'alx_hall_switch', name: 'ASH Patio Switch',      room: 'Entrance',    kind: 'switch',          hapService: 'Switch',               on: true, pos3d: [-0.8, 1.3, 1.7] },
  { id: 'alx_fountain',    name: 'ASH Fountain Plug',     room: 'Front Lawn',  kind: 'outlet',          hapService: 'Outlet',               on: true, pos3d: [0.9, 0.5, 5.2] },
  { id: 'alx_lounge_fan',  name: 'ASH Ceiling Fan',       room: 'Living Room', kind: 'fan',             hapService: 'Fanv2',                active: true, speed: 60, pos3d: [-3.8, 2.3, 0.5] },
  { id: 'alx_purifier',    name: 'ASH Air Purifier',      room: 'Bedroom',     kind: 'purifier',        hapService: 'AirPurifier',          active: true, autoMode: true, speed: 70, pos3d: [-5.6, 1.0, -3.0] },
  { id: 'alx_thermostat',  name: 'ASH Split Thermostat',  room: 'Bedroom',     kind: 'thermostat',      hapService: 'Thermostat',           active: true, hvacMode: 'cool', currentTemp: 22, targetTemp: 20, pos3d: [-4.6, 2.2, -4.6] },
  { id: 'alx_blinds',      name: 'ASH Window Blinds',     room: 'Study',       kind: 'blind',           hapService: 'WindowCovering',       open: true, position: 75, pos3d: [1.5, 1.8, 1.7] },
  { id: 'alx_garage',      name: 'ASH Garage Door',       room: 'Garage',      kind: 'garage',          hapService: 'GarageDoorOpener',     open: false, position: 0, pos3d: [4.3, 1.6, 1.8] },
  { id: 'alx_gate',        name: 'ASH Entrance Gate',     room: 'Driveway',    kind: 'gate',            hapService: 'GarageDoorOpener',     hapNote: 'uses GarageDoorOpener', open: false, position: 0, pos3d: [4.3, 1.35, 9.5] },
  { id: 'alx_front_lock',  name: 'ASH Front Deadbolt',    room: 'Entrance',    kind: 'lock',            hapService: 'LockMechanism',        locked: true, pos3d: [-0.2, 1.2, 1.8] },
  { id: 'alx_alarm',       name: 'ASH Security System',   room: 'Whole Home',  kind: 'security',        hapService: 'SecuritySystem',       mode: 'disarmed', stateCode: 3, pos3d: [0.5, 1.5, 1.7] },
  { id: 'alx_sprinkler',   name: 'ASH Lawn Sprinkler',    room: 'Front Lawn',  kind: 'valve',           hapService: 'Valve',                active: false, pos3d: [-3.2, 0.4, 5.4] },
  { id: 'alx_doorbell',    name: 'ASH Video Doorbell',    room: 'Entrance',    kind: 'doorbell',        hapService: 'Doorbell',             detected: false, pos3d: [0.2, 1.4, 1.9] },
  { id: 'alx_camera',      name: 'ASH Driveway Camera',   room: 'Driveway',    kind: 'camera',          hapService: 'MotionSensor',         detected: false, pos3d: [4.3, 2.4, 1.9] },
  { id: 'alx_occupancy',   name: 'ASH Radar Occupancy',   room: 'Living Room', kind: 'occupancy',       hapService: 'OccupancySensor',      detected: true, pos3d: [-2.4, 2.3, 0.2] },
  { id: 'alx_motion',      name: 'ASH Entry Motion',      room: 'Entrance',    kind: 'motion',          hapService: 'MotionSensor',         detected: false, pos3d: [0.3, 2.1, 2.0] },
  { id: 'alx_contact',     name: 'ASH Patio Contact',     room: 'Living Room', kind: 'contact',         hapService: 'ContactSensor',        detected: false, pos3d: [-4.8, 1.6, 1.8] },
  { id: 'alx_leak',        name: 'ASH Bath Leak Sensor',  room: 'Hall / Bath', kind: 'leak',            hapService: 'LeakSensor',           detected: false, pos3d: [-1.2, 0.3, -4.1] },
  { id: 'alx_smoke',       name: 'ASH Hall Smoke Alarm',  room: 'Hall / Bath', kind: 'smoke',           hapService: 'SmokeSensor',          detected: false, pos3d: [-1.1, 2.3, -3.2] },
  { id: 'alx_co',          name: 'ASH Garage CO Sensor',  room: 'Garage',      kind: 'co',              hapService: 'CarbonMonoxideSensor', detected: false, pos3d: [4.3, 2.1, -2.5] },
  { id: 'alx_temp',        name: 'ASH Room Temp Sensor',  room: 'Study',       kind: 'temp_sensor',     hapService: 'TemperatureSensor',    tempC: 22.5, pos3d: [1.5, 1.4, -1.8] },
  { id: 'alx_humidity',    name: 'ASH Humidity Sensor',   room: 'Bedroom',     kind: 'humidity_sensor', hapService: 'HumiditySensor',       humidityPct: 48, pos3d: [-3.4, 1.4, -3.6] },
  { id: 'alx_lux',         name: 'ASH Daylight Lux',      room: 'Front Lawn',  kind: 'lux_sensor',      hapService: 'LightSensor',          lux: 420, pos3d: [2.1, 0.9, 4.5] }
];

class Alexa3DShowcasePlatform extends EventEmitter {
  constructor(log, config, api) {
    super();
    this.log = log || console;
    this.config = config || {};
    this.api = api;
    this.httpPort = Number(this.config.port) || 8589;
    this.accessories = new Map();
    this.svcMap = new Map();
    this.devices = new Map();
    this.sseClients = new Set();
    this.latestCamFrames = new Map();
    this.activeStreams = new Map();
    this.frameTmpDir = os.tmpdir();
    for (const d of DEFAULT_ASH_21_DEVICES) {
      this.devices.set(d.id, Object.assign({}, d));
    }
    if (this.api && typeof this.api.on === 'function') {
      this.api.on('didFinishLaunching', () => this.start());
      this.api.on('shutdown', () => this.stop());
    }
  }

  configureAccessory(acc) {
    this.accessories.set(acc.UUID, acc);
  }

  getSpaceDescriptor() {
    return {
      schema: 'twincraft.space.v1',
      spaceId: 'alexa-21-type-showcase',
      ecosystem: 'homebridge-alexa',
      isolatedChildBridge: true,
      devices: Array.from(this.devices.values())
    };
  }

  start() {
    this._syncHapAccessories();
    if (this.config.enableHttp !== false) {
      this._startHttp();
    }
    if (this.log.info) {
      this.log.info(`[Alexa3DShowcase] Ready with ${this.devices.size} virtual HomeKit devices on port :${this.httpPort}`);
    }
  }

  stop() {
    if (this.httpServer) {
      try {
        this.httpServer.close();
      } catch {
        // ignore close errors
      }
      this.httpServer = null;
    }
  }

  _serviceForKind(kind) {
    const S = this.api.hap.Service;
    const map = {
      rgb_light: S.Lightbulb,
      switch: S.Switch,
      outlet: S.Outlet,
      fan: S.Fanv2,
      purifier: S.AirPurifier,
      thermostat: S.Thermostat,
      blind: S.WindowCovering,
      garage: S.GarageDoorOpener,
      lock: S.LockMechanism,
      security: S.SecuritySystem,
      valve: S.Valve,
      doorbell: S.Doorbell,
      camera: S.MotionSensor,
      occupancy: S.OccupancySensor,
      motion: S.MotionSensor,
      contact: S.ContactSensor,
      leak: S.LeakSensor,
      smoke: S.SmokeSensor,
      co: S.CarbonMonoxideSensor,
      temp_sensor: S.TemperatureSensor,
      humidity_sensor: S.HumiditySensor,
      lux_sensor: S.LightSensor
    };
    return map[kind] || S.Switch;
  }

  _syncHapAccessories() {
    if (!this.api || !this.api.hap) return;
    const S = this.api.hap.Service;
    const C = this.api.hap.Characteristic;
    const toRegister = [];

    for (const dev of this.devices.values()) {
      const uuid = this.api.hap.uuid.generate(`alexa-3d-showcase-${dev.id}`);
      let acc = this.accessories.get(uuid);
      const isNew = !acc;
      if (isNew) {
        acc = new this.api.platformAccessory(dev.name, uuid);
      }
      acc.getService(S.AccessoryInformation)
        .setCharacteristic(C.Manufacturer, 'VirtualSmartWorld 3D Twin')
        .setCharacteristic(C.Model, `ASH 3D ${dev.hapService}`)
        .setCharacteristic(C.SerialNumber, `TWIN-ALX-${dev.id.toUpperCase()}`);

      const svcType = this._serviceForKind(dev.kind);
      const svc = acc.getService(svcType) || acc.addService(svcType, dev.name);
      this._bindHapService(svc, dev);
      if ((dev.kind === 'camera' || dev.kind === 'doorbell') && this.api.hap.CameraController && typeof acc.configureController === 'function') {
        this._attachHapCameraController(acc, dev);
      }
      this.svcMap.set(dev.id, svc);
      this._pushStateToHap(dev);

      if (isNew) {
        this.accessories.set(uuid, acc);
        toRegister.push(acc);
      }
    }
    if (toRegister.length > 0) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, SHOWCASE_PLATFORM_NAME, toRegister);
    }
  }


  _getLiveOrSyntheticJpeg(kind, width, height, cb) {
    const existing = this.latestCamFrames.get(kind) || this.latestCamFrames.get('camera');
    if (existing && existing.length > 120) {
      cb(undefined, existing);
      return;
    }
    const jpgPath = path.join(this.frameTmpDir, `twin_ash_${kind}.jpg`);
    const w = Math.max(320, Number(width) || 640);
    const h = Math.max(180, Number(height) || 360);
    const ff = spawn('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', `color=c=0x0f172a:s=${w}x${h}:d=0.1`,
      '-frames:v', '1', '-q:v', '5', jpgPath,
    ], { stdio: 'ignore' });
    ff.on('error', () => cb(undefined, FALLBACK_JPEG));
    ff.on('close', () => {
      try {
        const buf = fs.readFileSync(jpgPath);
        this.latestCamFrames.set(kind, buf);
        cb(undefined, buf);
      } catch {
        cb(undefined, FALLBACK_JPEG);
      }
    });
  }

  _attachHapCameraController(acc, dev) {
    try {
      const hap = this.api.hap;
      const kind = dev.kind === 'doorbell' ? 'doorbell' : 'camera';
      const self = this;
      const delegate = {
        handleSnapshotRequest(request, callback) {
          self._getLiveOrSyntheticJpeg(kind, request.width, request.height, callback);
        },
        prepareStream(request, callback) {
          const sessionId = request.sessionID;
          const v = request.video || {};
          const localVPort = 45000 + Math.floor(Math.random() * 4000);
          self.activeStreams.set(sessionId, {
            kind,
            targetAddress: request.targetAddress,
            targetVideoPort: v.port,
            videoKey: Buffer.concat([v.srtp_key || Buffer.alloc(16), v.srtp_salt || Buffer.alloc(14)]),
            localVideoPort: localVPort,
            proc: null,
          });
          callback(undefined, {
            video: {
              port: localVPort,
              ssrc: hap.CameraController.generateSynchronisationSource(),
              srtp_key: v.srtp_key,
              srtp_salt: v.srtp_salt,
            },
          });
        },
        handleStreamRequest(request, callback) {
          const sessionId = request.sessionID;
          const sess = self.activeStreams.get(sessionId);
          if (request.type === 'start' && sess) {
            const jpgPath = path.join(self.frameTmpDir, `twin_ash_${sess.kind}.jpg`);
            if (!fs.existsSync(jpgPath)) {
              try {
                fs.writeFileSync(jpgPath, self.latestCamFrames.get(sess.kind) || FALLBACK_JPEG);
              } catch { /* ignore */ }
            }
            const v = request.video || {};
            const w = Math.min(1280, Number(v.width) || 640);
            const h = Math.min(720, Number(v.height) || 360);
            const fps = Math.min(15, Number(v.fps) || 10);
            const srtpB64 = sess.videoKey.toString('base64');
            try {
              sess.proc = spawn('ffmpeg', [
                '-re', '-f', 'image2', '-loop', '1', '-framerate', String(fps), '-i', jpgPath,
                '-vf', `scale=${w}:${h}`,
                '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-tune', 'zerolatency',
                '-b:v', '500k', '-payload_type', String(v.pt || 99),
                '-f', 'rtp', '-srtp_out_suite', 'AES_CM_128_HMAC_SHA1_80', '-srtp_out_params', srtpB64,
                `srtp://${sess.targetAddress}:${sess.targetVideoPort}?rtcpport=${sess.targetVideoPort}&pkt_size=1316`,
              ], { stdio: 'ignore' });
              sess.proc.on('error', () => {});
            } catch { /* ignore */ }
          } else if (request.type === 'stop') {
            if (sess && sess.proc) {
              try {
                sess.proc.kill('SIGKILL');
              } catch { /* ignore */ }
            }
            self.activeStreams.delete(sessionId);
          }
          callback();
        },
      };
      const controller = new hap.CameraController({
        cameraStreamCount: 2,
        delegate,
        streamingOptions: {
          supportedCryptoSuites: [hap.SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
          video: {
            resolutions: [[1280, 720, 15], [640, 360, 15], [320, 240, 15], [320, 180, 15]],
            codec: {
              profiles: [hap.H264Profile.BASELINE, hap.H264Profile.MAIN],
              levels: [hap.H264Level.LEVEL3_1, hap.H264Level.LEVEL3_2],
            },
          },
        },
      });
      acc.configureController(controller);
    } catch { /* ignore mock environments without full CameraController */ }
  }

  _bindHapService(svc, dev) {
    const C = this.api.hap.Characteristic;
    const apply = (p) => this.applyPatch(dev.id, p, 'homekit');

    if (dev.kind === 'rgb_light') {
      svc.getCharacteristic(C.On).onSet((v) => apply({ on: Boolean(v) }));
      svc.getCharacteristic(C.Brightness).onSet((v) => apply({ bri: Number(v), on: Number(v) > 0 }));
      svc.getCharacteristic(C.Hue).onSet((v) => apply({ hue: Number(v) }));
      svc.getCharacteristic(C.Saturation).onSet((v) => apply({ sat: Number(v) }));
    } else if (dev.kind === 'switch' || dev.kind === 'outlet') {
      svc.getCharacteristic(C.On).onSet((v) => apply({ on: Boolean(v) }));
    } else if (dev.kind === 'fan') {
      svc.getCharacteristic(C.Active).onSet((v) => apply({ active: Boolean(v) }));
      svc.getCharacteristic(C.RotationSpeed).onSet((v) => apply({ speed: Number(v), active: Number(v) > 0 }));
    } else if (dev.kind === 'purifier') {
      svc.getCharacteristic(C.Active).onSet((v) => apply({ active: Boolean(v) }));
      svc.getCharacteristic(C.RotationSpeed).onSet((v) => apply({ speed: Number(v), active: Number(v) > 0 }));
    } else if (dev.kind === 'thermostat') {
      svc.getCharacteristic(C.TargetHeatingCoolingState).onSet((v) => apply({ active: Number(v) !== 0 }));
      svc.getCharacteristic(C.TargetTemperature).onSet((v) => apply({ targetTemp: Number(v) }));
    } else if (dev.kind === 'blind') {
      svc.getCharacteristic(C.TargetPosition).onSet((v) => apply({ position: Number(v), open: Number(v) > 3 }));
    } else if ((dev.kind === 'garage' || dev.kind === 'gate')) {
      svc.getCharacteristic(C.TargetDoorState).onSet((v) => apply({ open: Number(v) === 0, position: Number(v) === 0 ? 100 : 0 }));
    } else if (dev.kind === 'lock') {
      svc.getCharacteristic(C.LockTargetState).onSet((v) => apply({ locked: Number(v) === 1 }));
    } else if (dev.kind === 'security') {
      const modes = { 0: 'stay', 1: 'away', 2: 'night', 3: 'disarmed' };
      svc.getCharacteristic(C.SecuritySystemTargetState).onSet((v) => apply({ stateCode: Number(v), mode: modes[Number(v)] || 'disarmed' }));
    } else if (dev.kind === 'valve') {
      svc.setCharacteristic(C.ValveType, C.ValveType.IRRIGATION);
      svc.getCharacteristic(C.Active).onSet((v) => apply({ active: Boolean(v) }));
    }
  }

  _pushStateToHap(dev) {
    const svc = this.svcMap.get(dev.id);
    if (!svc || !this.api) return;
    const C = this.api.hap.Characteristic;
    if (dev.kind === 'rgb_light') {
      svc.updateCharacteristic(C.On, Boolean(dev.on));
      svc.updateCharacteristic(C.Brightness, dev.bri || 0);
      svc.updateCharacteristic(C.Hue, dev.hue || 0);
      svc.updateCharacteristic(C.Saturation, dev.sat || 0);
    } else if (dev.kind === 'switch') {
      svc.updateCharacteristic(C.On, Boolean(dev.on));
    } else if (dev.kind === 'outlet') {
      svc.updateCharacteristic(C.On, Boolean(dev.on));
      svc.updateCharacteristic(C.OutletInUse, Boolean(dev.on));
    } else if (dev.kind === 'fan') {
      svc.updateCharacteristic(C.Active, dev.active ? 1 : 0);
      svc.updateCharacteristic(C.RotationSpeed, dev.speed || 0);
    } else if (dev.kind === 'purifier') {
      svc.updateCharacteristic(C.Active, dev.active ? 1 : 0);
      svc.updateCharacteristic(C.CurrentAirPurifierState, dev.active ? 2 : 0);
      svc.updateCharacteristic(C.TargetAirPurifierState, dev.autoMode ? 1 : 0);
      svc.updateCharacteristic(C.RotationSpeed, dev.speed || 0);
    } else if (dev.kind === 'thermostat') {
      svc.updateCharacteristic(C.CurrentHeatingCoolingState, dev.active ? 2 : 0);
      svc.updateCharacteristic(C.TargetHeatingCoolingState, dev.active ? 2 : 0);
      svc.updateCharacteristic(C.CurrentTemperature, dev.currentTemp || 22);
      svc.updateCharacteristic(C.TargetTemperature, dev.targetTemp || 20);
    } else if (dev.kind === 'blind') {
      svc.updateCharacteristic(C.CurrentPosition, dev.position || 0);
      svc.updateCharacteristic(C.TargetPosition, dev.position || 0);
      svc.updateCharacteristic(C.PositionState, 2);
    } else if ((dev.kind === 'garage' || dev.kind === 'gate')) {
      svc.updateCharacteristic(C.CurrentDoorState, dev.open ? 0 : 1);
      svc.updateCharacteristic(C.TargetDoorState, dev.open ? 0 : 1);
    } else if (dev.kind === 'lock') {
      svc.updateCharacteristic(C.LockCurrentState, dev.locked ? 1 : 0);
      svc.updateCharacteristic(C.LockTargetState, dev.locked ? 1 : 0);
    } else if (dev.kind === 'security') {
      svc.updateCharacteristic(C.SecuritySystemCurrentState, Number(dev.stateCode ?? 3));
      svc.updateCharacteristic(C.SecuritySystemTargetState, Number(dev.stateCode ?? 3));
    } else if (dev.kind === 'valve') {
      svc.updateCharacteristic(C.Active, dev.active ? 1 : 0);
      svc.updateCharacteristic(C.InUse, dev.active ? 1 : 0);
    } else if (dev.kind === 'doorbell' && dev.detected) {
      svc.updateCharacteristic(C.ProgrammableSwitchEvent, 0);
    } else if (dev.kind === 'occupancy') {
      svc.updateCharacteristic(C.OccupancyDetected, dev.detected ? 1 : 0);
    } else if (dev.kind === 'motion' || dev.kind === 'camera') {
      svc.updateCharacteristic(C.MotionDetected, Boolean(dev.detected));
    } else if (dev.kind === 'contact') {
      svc.updateCharacteristic(C.ContactSensorState, dev.detected ? 1 : 0);
    } else if (dev.kind === 'leak') {
      svc.updateCharacteristic(C.LeakDetected, dev.detected ? 1 : 0);
    } else if (dev.kind === 'smoke') {
      svc.updateCharacteristic(C.SmokeDetected, dev.detected ? 1 : 0);
    } else if (dev.kind === 'co') {
      svc.updateCharacteristic(C.CarbonMonoxideDetected, dev.detected ? 1 : 0);
    } else if (dev.kind === 'temp_sensor') {
      svc.updateCharacteristic(C.CurrentTemperature, dev.tempC ?? 22.5);
    } else if (dev.kind === 'humidity_sensor') {
      svc.updateCharacteristic(C.CurrentRelativeHumidity, dev.humidityPct ?? 48);
    } else if (dev.kind === 'lux_sensor') {
      svc.updateCharacteristic(C.CurrentAmbientLightLevel, Math.max(0.0001, dev.lux ?? 420));
    }
  }

  applyPatch(id, patch, source = 'ui') {
    const dev = this.devices.get(id);
    if (!dev) return null;
    Object.assign(dev, patch);
    if (source !== 'homekit') {
      this._pushStateToHap(dev);
    }
    this._broadcast('state_patch', { source, device: dev });
    return dev;
  }

  resetAll() {
    for (const d of DEFAULT_ASH_21_DEVICES) {
      this.devices.set(d.id, Object.assign({}, d));
      this._pushStateToHap(this.devices.get(d.id));
    }
    this._broadcast('init', { devices: Array.from(this.devices.values()) });
  }

  _broadcast(event, data) {
    const msg = `event: ${event}
data: ${JSON.stringify(data)}

`;
    for (const res of this.sseClients) {
      try {
        res.write(msg);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  _startHttp() {
    this.httpServer = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      const u = new URL(req.url, 'http://localhost');
      const readBody = () => new Promise((resolve) => {
        let b = '';
        req.on('data', (c) => (b += c));
        req.on('end', () => {
          try {
            resolve(JSON.parse(b || '{}'));
          } catch {
            resolve({});
          }
        });
      });

      if (req.method === 'GET' && u.pathname.startsWith('/models/')) {
        const safeName = path.basename(u.pathname);
        const fileP = path.join(__dirname, 'models', safeName);
        if (fs.existsSync(fileP) && fs.statSync(fileP).isFile()) {
          const ext = path.extname(safeName).toLowerCase();
          const mime = ext === '.glb' ? 'model/gltf-binary' : (ext === '.json' ? 'application/json' : 'application/javascript; charset=utf-8');
          res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': ext === '.json' ? 'no-cache' : 'public, max-age=86400' });
          fs.createReadStream(fileP).pipe(res);
          return;
        }
        res.writeHead(404); res.end('Not found'); return;
      }
      if (req.method === 'POST' && u.pathname === '/api/camera/frame') {
        readBody().then((j) => {
          const kind = j.kind === 'doorbell' ? 'doorbell' : 'camera';
          const b64 = String(j.jpegBase64 || '').replace(/^data:image\/jpeg;base64,/, '');
          if (b64.length > 64) {
            const buf = Buffer.from(b64, 'base64');
            this.latestCamFrames.set(kind, buf);
            try {
              fs.writeFileSync(path.join(this.frameTmpDir, `twin_ash_${kind}.jpg`), buf);
            } catch { /* ignore tmp write errors */ }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/camera/snapshot.jpg') {
        const kind = u.searchParams.get('kind') === 'doorbell' ? 'doorbell' : 'camera';
        this._getLiveOrSyntheticJpeg(kind, 640, 360, (_err, buf) => {
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
          res.end(buf || FALLBACK_JPEG);
        });
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/state') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ devices: Array.from(this.devices.values()) }));
      } else if (u.pathname === '/api/twincraft/space') {
        if (req.method === 'POST') {
          readBody().then((doc) => {
            if (Array.isArray(doc.devices)) {
              for (const sd of doc.devices) {
                if (sd && sd.id) this.applyPatch(sd.id, sd, 'twincraft');
              }
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(this.getSpaceDescriptor()));
          });
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(this.getSpaceDescriptor(), null, 2));
        }
      } else if (req.method === 'GET' && u.pathname === '/api/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`event: init
data: ${JSON.stringify({ devices: Array.from(this.devices.values()) })}

`);
        this.sseClients.add(res);
        req.on('close', () => this.sseClients.delete(res));
      } else if (req.method === 'POST' && u.pathname === '/api/command') {
        readBody().then((body) => {
          const id = body.id;
          delete body.id;
          const updated = this.applyPatch(id, body, 'ui');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: Boolean(updated), device: updated }));
        });
      } else if (req.method === 'POST' && u.pathname === '/api/reset') {
        this.resetAll();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } else {
        const buf = Buffer.from(SHOWCASE_HTML, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length });
        res.end(buf);
      }
    });
    this.httpServer.on('error', () => {});
    this.httpServer.listen(this.httpPort, '0.0.0.0');
  }
}

module.exports = {
  Alexa3DShowcasePlatform,
  SHOWCASE_PLATFORM_NAME,
  DEFAULT_ASH_21_DEVICES
};
