"use strict";

const { alexaLocal: AlexaLocal } = require('./lib/alexaLocal.js');
const alexaActions = require('./lib/alexaActions.js');
const { AlexaInboundManager } = require('./lib/alexaInbound.js');
const { EventEmitter } = require('events');
const os = require("os");
const process = require("process");
const packageConfig = require('../package.json');

let Service, Characteristic;

module.exports = function (homebridge) {
  Service = homebridge.hap.Service;
  Characteristic = homebridge.hap.Characteristic;

  homebridge.registerPlatform("homebridge-alexa", "Alexa", AlexaHome);
  const { Alexa3DShowcasePlatform, SHOWCASE_PLATFORM_NAME } = require('./showcase/alexa3dShowcase');
  homebridge.registerPlatform(SHOWCASE_PLATFORM_NAME, Alexa3DShowcasePlatform);
};

class AlexaHome {
  constructor(log, config, api) {
    this.log = log;
    this.api = api;
    this.eventBus = new EventEmitter();
    this.config = config || {};
    this.cachedAccessories = new Map();
    this.exportedEndpointIds = new Set();

    const defaults = {
      pin: "031-45-154",
      username: false,
      password: false,
      filter: null,
      instanceDenylist: null,
      autoExcludeSandboxes: true,
      inbound: false,
      amazonDomain: "amazon.com",
      acceptLanguage: "en-US",
      authProxyPort: 7280,
      inboundPollSec: 60,
      inboundAuthFile: null,
      autoPurgeTwinGhosts: false,
      beta: false,
      routines: false,
      combine: false,
      oldParser: false,
      refresh: 60 * 15,
      speakers: false,
      inputs: false,
      channel: false,
      blind: false,
      thermostatTurnOn: 0,
      deviceListHandling: [],
      deviceList: [],
      door: false,
      name: "Alexa",
      mergeServiceName: false,
      CloudTransport: "mqtts",
      LegacyCloudTransport: false,
      keepalive: 5,
      enhancedSkip: false,
      alexaAlertSensors: false,
      deviceCleanup: false,
      debug: false,
    };

    Object.assign(this, defaults, this.config);
    this.keepalive = Math.max(this.keepalive, 1) * 60;

    // Preserve static `accessories(callback)` behavior when `inbound` is false so existing unit tests
    // and legacy setups behave identically; switch to dynamic platform mode when `inbound: true`.
    if (!this.inbound) {
      this.accessories = (callback) => {
        callback([new AlexaService(this.name, this.log)]);
      };
    }

    if (!['mqtt', 'wss', 'mqtts'].includes(this.CloudTransport)) {
      this.log.error("Invalid CloudTransport setting, defaulting to mqtts.");
      this.CloudTransport = "mqtts";
    }

    if (this.debug) {
      const debugEnable = require('debug');
      const namespaces = debugEnable.disable() || '';
      debugEnable.enable(`${namespaces},alexa*`);
    }

    if (!this.username || !this.password) {
      this.log.error("Missing username and password");
    }

    if (this.oldParser) {
      this.log.error("oldParser was deprecated with version 0.5.0, defaulting to new Parser.");
    }

    if (api) {
      this.api.on('didFinishLaunching', () => this.didFinishLaunching());
    }

    this.log.info(
      '%s v%s, node %s, homebridge v%s',
      packageConfig.name, packageConfig.version, process.version, api ? api.serverVersion : 'unknown'
    );
  }

  configureAccessory(accessory) {
    this.cachedAccessories.set(accessory.UUID, accessory);
  }

  _ensureDynamicContactSensor() {
    if (!this.inbound || !this.api || !this.api.hap || !this.api.platformAccessory) {
      return null;
    }
    const hostname = os.hostname();
    const uuid = this.api.hap.uuid.generate(`homebridge-alexa-contact:${hostname}:${this.name}`);
    let acc = this.cachedAccessories.get(uuid);
    let isNew = false;
    if (!acc) {
      const PlatformAccessory = this.api.platformAccessory;
      acc = new PlatformAccessory(this.name, uuid);
      isNew = true;
    }
    const info = acc.getService(Service.AccessoryInformation) || acc.addService(Service.AccessoryInformation);
    info
      .setCharacteristic(Characteristic.Manufacturer, "homebridge-alexa")
      .setCharacteristic(Characteristic.SerialNumber, hostname)
      .setCharacteristic(Characteristic.FirmwareRevision, packageConfig.version);

    const contactService = acc.getService(Service.ContactSensor) || acc.addService(Service.ContactSensor, this.name);
    if (isNew) {
      this.cachedAccessories.set(uuid, acc);
      this.api.registerPlatformAccessories("homebridge-alexa", "Alexa", [acc]);
    }
    return contactService;
  }

  didFinishLaunching() {
    const host = this.beta ? 'clone.homebridge.ca' : (this.CloudTransport === 'wss' ? 'www.homebridge.ca' : 'alexa.homebridge.ca');
    const mqttURL = this.CloudTransport === 'wss'
      ? `wss://${host}/ws`
      : `${this.CloudTransport}://${host}:${this.CloudTransport === 'mqtts' ? '8883' : '1883'}/`;

    const dynamicContactService = this._ensureDynamicContactSensor();

    const options = {
      api: this.api,
      log: this.log,
      debug: this.debug,
      platform: this,
      mqttURL,
      transport: this.CloudTransport,
      mqttOptions: {
        username: this.username,
        password: this.password,
        reconnectPeriod: 65000,
        keepalive: this.CloudTransport === 'wss' ? 55 : this.keepalive,
        rejectUnauthorized: false,
      },
      pin: this.pin,
      refresh: this.refresh,
      eventBus: this.eventBus,
      oldParser: this.oldParser,
      combine: this.combine,
      speakers: this.speakers,
      filter: this.filter,
      instanceDenylist: this.instanceDenylist,
      autoExcludeSandboxes: this.autoExcludeSandboxes,
      alexaService: dynamicContactService,
      Characteristic,
      inputs: this.inputs,
      channel: this.channel,
      thermostatTurnOn: this.thermostatTurnOn,
      blind: this.blind,
      deviceListHandling: this.deviceListHandling,
      deviceList: this.deviceList,
      door: this.door,
      mergeServiceName: this.mergeServiceName,
      routines: this.routines,
      enhancedSkip: this.enhancedSkip,
      alexaAlertSensors: this.alexaAlertSensors,
    };

    this.log(options.filter
      ? `Starting Homebridge discovery with filter: '${options.filter}'`
      : "Starting Homebridge discovery");

    alexaActions.hapDiscovery(options);

    this.alexa = new AlexaLocal(options);

    this.eventBus.on('hapEvent', alexaActions.alexaEvent.bind(this));

    this.eventBus.on('System', msg => this.log.error("ERROR:", msg.directive.header.message));
    this.eventBus.on('Warning', msg => this.log.warn("Warning:", msg.directive.header.message));
    this.eventBus.on('Information', msg => this.log("Info:", msg.directive.header.message));

    this.eventBus.on('Alexa', alexaActions.alexaMessage.bind(this));
    this.eventBus.on('Alexa.Discovery', alexaActions.alexaDiscovery.bind(this));
    this.eventBus.on('Alexa.PowerController', alexaActions.alexaPowerController.bind(this));
    this.eventBus.on('Alexa.PowerLevelController', alexaActions.alexaPowerLevelController.bind(this));
    this.eventBus.on('Alexa.ColorController', alexaActions.alexaColorController.bind(this));
    this.eventBus.on('Alexa.ColorTemperatureController', alexaActions.alexaColorTemperatureController.bind(this));
    this.eventBus.on('Alexa.PlaybackController', alexaActions.alexaPlaybackController.bind(this));
    this.eventBus.on('Alexa.Speaker', alexaActions.alexaSpeaker.bind(this));
    this.eventBus.on('Alexa.ThermostatController', alexaActions.alexaThermostatController.bind(this));
    this.eventBus.on('Alexa.LockController', alexaActions.alexaLockController.bind(this));
    this.eventBus.on('Alexa.ChannelController', alexaActions.alexaChannelController.bind(this));
    this.eventBus.on('Alexa.StepSpeaker', alexaActions.alexaStepSpeaker.bind(this));
    this.eventBus.on('Alexa.InputController', alexaActions.alexaInputController.bind(this));
    this.eventBus.on('Alexa.ModeController', alexaActions.alexaModeController.bind(this));
    this.eventBus.on('Alexa.RangeController', alexaActions.alexaRangeController.bind(this));

    // Optional Duplex Inbound Sync (Alexa -> HomeKit) + homebridge.ca Cloud Auth Relay listener
    this.inboundManager = new AlexaInboundManager(this, this.api, this.log, this.config);

    // Allows homebridge.ca cloud service to push/rotate Amazon session bundles over existing MQTT channel!
    this.eventBus.on('Alexa.DuplexAuth', (msg, callback) => {
      const bundle = msg?.directive?.payload?.authBundle || msg?.directive?.payload;
      const ok = this.inboundManager.applyCloudAuthBundle(bundle);
      if (typeof callback === 'function') {
        callback(null, {
          event: {
            header: {
              namespace: 'Alexa.DuplexAuth',
              name: ok ? 'AuthApplied.Response' : 'ErrorResponse',
              payloadVersion: '3',
              messageId: msg?.directive?.header?.messageId || ''
            },
            payload: { applied: ok }
          }
        });
      }
    });

    if (this.inbound) {
      setTimeout(() => {
        try {
          alexaActions.alexaDiscovery.call(options, null, () => {});
        } catch {
          // Ignore discovery pre-warm error
        }
        setTimeout(() => this.inboundManager.start(), 2500);
      }, 7000);
    }
  }
}

class AlexaService {
  constructor(name, log) {
    this.name = name;
    this.log = log;
  }

  getServices() {
    const informationService = new Service.AccessoryInformation();
    const hostname = os.hostname();

    informationService
      .setCharacteristic(Characteristic.Manufacturer, "homebridge-alexa")
      .setCharacteristic(Characteristic.SerialNumber, hostname)
      .setCharacteristic(Characteristic.FirmwareRevision, packageConfig.version);

    const contactSensorService = new Service.ContactSensor(this.name);

    return [informationService, contactSensorService];
  }
}
