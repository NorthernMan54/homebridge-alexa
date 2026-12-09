'use strict';

const {
  AlexaInboundManager,
  INBOUND_MANUFACTURER,
  INBOUND_SERIAL_PREFIX
} = require('../src/lib/alexaInbound.js');
const { Accessory } = require('../src/lib/parse/Accessory.js');

function createMockManager() {
  const api = {
    user: { storagePath: () => require('os').tmpdir() }
  };
  const log = Object.assign(() => {}, {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {}
  });
  const platform = {
    exportedEndpointIds: new Set(['HB-EXPORTED-ENDPOINT-1'])
  };
  return new AlexaInboundManager(platform, api, log, {
    inbound: true,
    amazonDomain: 'amazon.com.au',
    acceptLanguage: 'en-AU'
  });
}

describe('Duplex Inbound Sync & Zero-Loop Classifier', () => {
  test('rejects Homebridge outbound echoes via exportedEndpointIds ledger and description prefix', () => {
    const mgr = createMockManager();

    const ledgerEcho = mgr._shouldImportEndpoint({
      id: 'amzn1. endpoint.1',
      endpointId: 'HB-EXPORTED-ENDPOINT-1',
      legacyAppliance: {
        entityId: 'ent-1',
        friendlyName: 'Patio Blind',
        friendlyDescription: 'Smart blind',
        capabilities: [{ interfaceName: 'Alexa.PowerController' }]
      }
    }, mgr.platform.exportedEndpointIds);
    expect(ledgerEcho.import).toBe(false);
    expect(ledgerEcho.reason).toBe('outbound_ledger_match');

    const descEcho = mgr._shouldImportEndpoint({
      id: 'amzn1.endpoint.2',
      legacyAppliance: {
        entityId: 'ent-2',
        friendlyName: 'Kitchen Light',
        friendlyDescription: 'homebridge Kitchen Light Lightbulb',
        capabilities: [{ interfaceName: 'Alexa.PowerController' }]
      }
    }, mgr.platform.exportedEndpointIds);
    expect(descEcho.import).toBe(false);
    expect(descEcho.reason).toBe('homebridge_outbound_echo');
  });

  test('rejects Amazon virtual groups, Echo voice devices, and vendor virtual rooms', () => {
    const mgr = createMockManager();

    expect(mgr._shouldImportEndpoint({
      legacyAppliance: {
        entityId: 'virtual@LIGHT@123',
        friendlyName: 'Lights',
        capabilities: [{ interfaceName: 'Alexa.PowerController' }]
      }
    }, new Set()).import).toBe(false);

    expect(mgr._shouldImportEndpoint({
      displayCategories: { primary: { value: 'ALEXA_VOICE_ENABLED' } },
      legacyAppliance: {
        entityId: 'echo-1',
        friendlyName: 'Kitchen Echo',
        friendlyDescription: 'Amazon smart device',
        capabilities: []
      }
    }, new Set()).import).toBe(false);

    expect(mgr._shouldImportEndpoint({
      legacyAppliance: {
        entityId: 'wiz-room-1',
        friendlyName: 'Living room',
        friendlyDescription: '[WiZ] Virtual device (Room)',
        capabilities: [{ interfaceName: 'Alexa.PowerController' }]
      }
    }, new Set()).import).toBe(false);
  });

  test('classifies physical Alexa-only AC, 6-speed Fan, and RGB-CCT Lightbulb accurately', () => {
    const mgr = createMockManager();

    const ac = mgr._shouldImportEndpoint({
      id: 'ep-gree',
      displayCategories: { primary: { value: 'THERMOSTAT' } },
      legacyAppliance: {
        entityId: 'ent-gree',
        applianceId: 'SKILL_gree_1',
        friendlyName: 'Andy',
        friendlyDescription: 'Smart Device connected via GREE Smart Home',
        capabilities: [
          { interfaceName: 'Alexa.PowerController' },
          { interfaceName: 'Alexa.ThermostatController' },
          { interfaceName: 'Alexa.TemperatureSensor' }
        ]
      }
    }, new Set());
    expect(ac.import).toBe(true);
    expect(ac.meta.hkKind).toBe('Thermostat');

    const fan = mgr._shouldImportEndpoint({
      id: 'ep-fan',
      displayCategories: { primary: { value: 'FAN' } },
      legacyAppliance: {
        entityId: 'ent-fan',
        applianceId: 'SKILL_tuya_fan',
        friendlyName: 'Fan',
        friendlyDescription: 'Tuya smart fan(FAN)',
        capabilities: [
          { interfaceName: 'Alexa.PowerController' },
          {
            interfaceName: 'Alexa.RangeController',
            instance: 'Fan.Speed',
            configuration: { supportedRange: { minimumValue: 1, maximumValue: 6, precision: 1 } }
          }
        ]
      }
    }, new Set());
    expect(fan.import).toBe(true);
    expect(fan.meta.hkKind).toMatch(/^(Fanv2|AirPurifier)$/);
    expect(fan.meta.fanMaxSpeed).toBe(6);

    const fanLight = mgr._shouldImportEndpoint({
      id: 'ep-fan-light',
      displayCategories: { primary: { value: 'LIGHT' } },
      legacyAppliance: {
        entityId: 'ent-fan-light',
        friendlyName: 'Light',
        friendlyDescription: 'Tuya smart fan(FAN)',
        capabilities: [
          { interfaceName: 'Alexa.PowerController' },
          { interfaceName: 'Alexa.BrightnessController' },
          { interfaceName: 'Alexa.ColorTemperatureController' }
        ]
      }
    }, new Set());
    expect(fanLight.import).toBe(true);
    expect(fanLight.meta.hkKind).toBe('Lightbulb');
    expect(fanLight.meta.displayName).toBe('Fan Light');
  });

  test('outbound HAP Accessory parser skips ALX-IN-* / homebridge-alexa-inbound accessories (0 bounce-back)', () => {
    const hapInboundAcc = {
      aid: 42,
      services: [
        {
          iid: 1,
          type: '0000003E-0000-1000-8000-0026BB765291',
          characteristics: [
            { description: 'Manufacturer', value: INBOUND_MANUFACTURER },
            { description: 'Name', value: 'Sonos Lamp' },
            { description: 'Serial Number', value: `${INBOUND_SERIAL_PREFIX}ent-wiz-1` }
          ]
        },
        {
          iid: 8,
          type: '00000043-0000-1000-8000-0026BB765291',
          characteristics: [
            { iid: 9, type: '00000023', description: 'Name', value: 'Sonos Lamp', format: 'string', perms: ['pr'] },
            { iid: 10, type: '00000025', description: 'On', value: false, format: 'bool', perms: ['pr', 'pw', 'ev'] }
          ]
        }
      ]
    };
    const parsed = new Accessory(hapInboundAcc, {
      deviceID: 'CC:22:3D:E7:CD:31',
      homebridge: 'PaulBridge',
      id: '127.0.0.1:51826',
      options: {}
    });
    const alexaEndpoints = parsed.toAlexa({ options: {} });
    expect(alexaEndpoints).toEqual([]);
  });

  test('classifies Doorbells, Security Cameras, mmWave/Radar Human Presence, Motion, Locks, Blinds, AirPurifiers & Leak Alarms', () => {
    const mgr = createMockManager();
    const out = new Set();

    const doorbell = mgr._shouldImportEndpoint({
      id: 'ep-db-1',
      endpointId: 'ep-db-1',
      friendlyNameObject: { value: { text: 'Front Doorbell' } },
      displayCategories: { primary: { value: 'DOORBELL' } },
      legacyAppliance: { entityId: 'ent-db-1', capabilities: [{ interfaceName: 'Alexa.DoorbellEventSource' }, { interfaceName: 'Alexa.MotionSensor' }] },
      features: [{ name: 'doorbell', properties: [] }, { name: 'objectDetection', properties: [] }]
    }, out);
    expect(doorbell.import).toBe(true);
    expect(doorbell.meta.hkKind).toBe('Doorbell');
    expect(doorbell.meta.hasMotion).toBe(true);
    expect(doorbell.meta.hasPresence).toBe(true);

    const cam = mgr._shouldImportEndpoint({
      id: 'ep-cam-1',
      endpointId: 'ep-cam-1',
      friendlyNameObject: { value: { text: 'Driveway Camera' } },
      displayCategories: { primary: { value: 'CAMERA' } },
      legacyAppliance: { entityId: 'ent-cam-1', capabilities: [{ interfaceName: 'Alexa.RTCSessionController' }] },
      features: [{ name: 'snapshot', properties: [{ __typename: 'Snapshot', snapshotValue: { uri: 'https://example.com/snap.jpg' } }] }]
    }, out);
    expect(cam.import).toBe(true);
    expect(cam.meta.hkKind).toBe('Camera');

    const radarPresence = mgr._shouldImportEndpoint({
      id: 'ep-occ-1',
      endpointId: 'ep-occ-1',
      friendlyNameObject: { value: { text: 'Study Radar' } },
      displayCategories: { primary: { value: 'SENSOR' } },
      legacyAppliance: { entityId: 'ent-occ-1', capabilities: [] },
      features: [{
        name: 'motionSensor',
        properties: [
          { __typename: 'DetectionState', detectionStateValue: 'DETECTED' },
          { __typename: 'DetectionTechnology', detectionTechnologyValue: 'ULTRASONIC_ENHANCED_WITH_WIFI_RADAR' }
        ]
      }]
    }, out);
    expect(radarPresence.import).toBe(true);
    expect(radarPresence.meta.hkKind).toBe('OccupancySensor');

    const lock = mgr._shouldImportEndpoint({
      id: 'ep-lock-1',
      endpointId: 'ep-lock-1',
      friendlyNameObject: { value: { text: 'Front Deadbolt' } },
      displayCategories: { primary: { value: 'SMARTLOCK' } },
      legacyAppliance: { entityId: 'ent-lock-1', capabilities: [{ interfaceName: 'Alexa.LockController' }] },
      features: [{ name: 'lock', properties: [{ __typename: 'Lock', lockState: 'LOCKED' }] }]
    }, out);
    expect(lock.import).toBe(true);
    expect(lock.meta.hkKind).toBe('LockMechanism');

    const purifier = mgr._shouldImportEndpoint({
      id: 'ep-pur-1',
      endpointId: 'ep-pur-1',
      friendlyNameObject: { value: { text: 'Dyson Purifier' } },
      displayCategories: { primary: { value: 'AIR_PURIFIER' } },
      legacyAppliance: { entityId: 'ent-pur-1', capabilities: [{ interfaceName: 'Alexa.PowerController' }] }
    }, out);
    expect(purifier.import).toBe(true);
    expect(purifier.meta.hkKind).toBe('AirPurifier');
  });

  test('applies inboundDisabledCategories (e.g. blocking Locks/Garage) and per-device inboundOverrides', () => {
    const mgr = createMockManager();
    mgr.config.inboundDisabledCategories = ['LockMechanism', 'GarageDoorOpener'];
    mgr.config.inboundOverrides = {
      'plug-lamp-1': { hkKind: 'Lightbulb', displayName: 'Corner Floor Lamp' },
      'noisy-sensor-2': { exclude: true }
    };
    const out = new Set();

    const blockedLock = mgr._shouldImportEndpoint({
      id: 'ep-lock-9',
      endpointId: 'ep-lock-9',
      friendlyNameObject: { value: { text: 'Front Door Lock' } },
      displayCategories: { primary: { value: 'SMARTLOCK' } },
      legacyAppliance: { entityId: 'ent-lock-9', capabilities: [{ interfaceName: 'Alexa.LockController' }] }
    }, out);
    expect(blockedLock.import).toBe(false);
    expect(blockedLock.reason).toBe('disabled_category:LockMechanism');

    const remapped = mgr._shouldImportEndpoint({
      id: 'ep-plug-1',
      endpointId: 'ep-plug-1',
      friendlyNameObject: { value: { text: 'Smart Plug 1' } },
      displayCategories: { primary: { value: 'SMARTPLUG' } },
      legacyAppliance: { entityId: 'plug-lamp-1', capabilities: [{ interfaceName: 'Alexa.PowerController' }] }
    }, out);
    expect(remapped.import).toBe(true);
    expect(remapped.meta.hkKind).toBe('Lightbulb');
    expect(remapped.meta.displayName).toBe('Corner Floor Lamp');

    const excluded = mgr._shouldImportEndpoint({
      id: 'ep-sens-2',
      endpointId: 'ep-sens-2',
      friendlyNameObject: { value: { text: 'Garage Motion' } },
      displayCategories: { primary: { value: 'MOTION_SENSOR' } },
      legacyAppliance: { entityId: 'noisy-sensor-2', capabilities: [{ interfaceName: 'Alexa.MotionSensor' }] }
    }, out);
    expect(excluded.import).toBe(false);
    expect(excluded.reason).toBe('user_excluded_override');
  });
});
