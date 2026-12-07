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
    expect(fan.meta.hkKind).toBe('Fanv2');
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
});
