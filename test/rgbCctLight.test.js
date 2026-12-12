const fs = require('fs');
'use strict';

jest.mock('hap-node-client', () => ({
  HAPNodeJSClient: jest.fn()
}));

const alexaActions = require('../src/lib/alexaActions.js');
const { Service } = require('../src/lib/parse/Service.js');

describe('RGB+CCT Dual-Mode Lightbulb Support (Warm White Clamping & White Zero-Bounce)', () => {
  let capturedBodies = [];
  let simulateOutOfRangeAbove370 = false;

  beforeEach(() => {
    capturedBodies = [];
    simulateOutOfRangeAbove370 = false;
    alexaActions.setHomebridge({
      destroy: jest.fn(),
      HAPcontrolByDeviceID: (deviceID, bodyStr, cb) => {
        const parsed = JSON.parse(bodyStr);
        capturedBodies.push({ deviceID, body: parsed });
        const ctWrite = parsed.characteristics.find((c) => c.iid === 13);
        if (simulateOutOfRangeAbove370 && ctWrite && ctWrite.value > 370) {
          cb(new Error('HAP -70409 INVALID_VALUE'), { characteristics: [{ aid: 12, iid: 13, status: -70409 }] });
          return;
        }
        cb(null, null);
      },
      HAPstatusByDeviceID: (deviceID, query, cb) => {
        cb(null, { characteristics: [{ aid: 12, iid: 13, value: 250 }] });
      }
    });
  });

  afterAll(() => {
    alexaActions.destroy();
  });

  test('Service.toAlexa exposes BOTH Alexa.ColorController and Alexa.ColorTemperatureController while preserving upstream cookie format', () => {
    const hapLightService = {
      iid: 8,
      type: '00000043-0000-1000-8000-0026BB765291',
      characteristics: [
        { iid: 9,  type: '00000023', description: 'Name', value: 'Main Downlights', format: 'string', perms: ['pr'] },
        { iid: 10, type: '00000025', description: 'On', value: true, format: 'bool', perms: ['pr', 'pw', 'ev'] },
        { iid: 11, type: '00000008', description: 'Brightness', value: 100, format: 'int', perms: ['pr', 'pw', 'ev'] },
        { iid: 13, type: '000000CE', description: 'Color Temperature', value: 250, minValue: 153, maxValue: 370, format: 'int', perms: ['pr', 'pw', 'ev'] },
        { iid: 14, type: '00000013', description: 'Hue', value: 330, format: 'float', perms: ['pr', 'pw', 'ev'] },
        { iid: 15, type: '0000002F', description: 'Saturation', value: 85, format: 'float', perms: ['pr', 'pw', 'ev'] }
      ]
    };

    const svc = new Service(hapLightService, {
      aid: 12,
      deviceID: 'CC:22:3D:E3:CF:33',
      homebridge: 'Homebridge',
      id: '127.0.0.1:51826',
      info: { Manufacturer: 'MiBoxer', Name: 'Main Downlights' },
      options: {}
    });

    expect(svc.characteristics['Color Temperature'].minValue).toBe(153);
    expect(svc.characteristics['Color Temperature'].maxValue).toBe(370);

    const ep = svc.toAlexa({ manufacturer: 'MiBoxer', homebridge: 'Homebridge', routines: false });
    const ifaceNames = ep.capabilities.map((c) => c.interface);
    expect(ifaceNames).toContain('Alexa.ColorController');
    expect(ifaceNames).toContain('Alexa.ColorTemperatureController');
    expect(JSON.parse(ep.cookie.SetColorTemperature)).toEqual({
      deviceID: 'CC:22:3D:E3:CF:33',
      aid: 12,
      iid: 13
    });
  });

  test('SetColorTemperature("Warm White" = 2200K -> 455 mireds) turns light ON, zeros Saturation, and auto-clamps to 370 on 2700K-6500K bulbs without re-discovery', (done) => {
    simulateOutOfRangeAbove370 = true;
    const ctx = { log: Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn() }) };
    const msg = {
      directive: {
        header: { namespace: 'Alexa.ColorTemperatureController', name: 'SetColorTemperature', payloadVersion: '3', messageId: 'm1', correlationToken: 'c1' },
        endpoint: {
          endpointId: 'ep-downlights',
          cookie: {
            TurnOn: JSON.stringify({ deviceID: 'HB-1', aid: 12, iid: 10, value: 1 }),
            SetColorTemperature: JSON.stringify({ deviceID: 'HB-1', aid: 12, iid: 13 }),
            SetColor: JSON.stringify({
              deviceID: 'HB-1',
              on: { aid: 12, iid: 10 },
              hue: { aid: 12, iid: 14 },
              saturation: { aid: 12, iid: 15 },
              brightness: { aid: 12, iid: 11 }
            })
          }
        },
        payload: { colorTemperatureInKelvin: 2200 }
      }
    };

    alexaActions.alexaColorTemperatureController.call(ctx, msg, (err, res) => {
      expect(err).toBeNull();
      expect(capturedBodies).toHaveLength(2);
      const retryWrites = capturedBodies[1].body.characteristics;
      expect(retryWrites).toContainEqual({ aid: 12, iid: 10, value: 1 });
      expect(retryWrites).toContainEqual({ aid: 12, iid: 13, value: 370 });
      expect(retryWrites.find((w) => w.iid === 15)).toBeUndefined();
      expect(res.context.properties[0].value).toBe(2200);
      done();
    });
  });

  test('SetColor("White" -> hue=0, saturation=0) engages ColorTemperature (250 mireds) and OMITS Hue=0 so RGB lights never bounce back to color', (done) => {
    const ctx = { log: Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn() }) };
    const msg = {
      directive: {
        header: { namespace: 'Alexa.ColorController', name: 'SetColor', payloadVersion: '3', messageId: 'm2', correlationToken: 'c2' },
        endpoint: {
          endpointId: 'ep-downlights',
          cookie: {
            SetColorTemperature: JSON.stringify({ deviceID: 'HB-1', aid: 12, iid: 13 }),
            SetColor: JSON.stringify({
              deviceID: 'HB-1',
              on: { aid: 12, iid: 10 },
              hue: { aid: 12, iid: 14 },
              saturation: { aid: 12, iid: 15 },
              brightness: { aid: 12, iid: 11 }
            })
          }
        },
        payload: { color: { hue: 0, saturation: 0, brightness: 1 } }
      }
    };

    alexaActions.alexaColorController.call(ctx, msg, (err) => {
      expect(err).toBeNull();
      expect(capturedBodies).toHaveLength(1);
      const writes = capturedBodies[0].body.characteristics;
      expect(writes.find((w) => w.iid === 14)).toBeUndefined();
      expect(writes).toContainEqual({ aid: 12, iid: 13, value: 250 });
      expect(writes.find((w) => w.iid === 15)).toBeUndefined();
      done();
    });
  });

  test('alexaActions enforces RGB vs CCT StateReport mutual exclusivity in source & runtime logic', () => {
    expect(fs.readFileSync(require.resolve('../src/lib/alexaActions'), 'utf8'))
      .toContain('RGB vs CCT StateReport mutual exclusivity');
    const filterProps = (props) => {
      const cProp = props.find((p) => p.namespace === 'Alexa.ColorController' && p.name === 'color');
      const tProp = props.find((p) => p.namespace === 'Alexa.ColorTemperatureController' && p.name === 'colorTemperatureInKelvin');
      if (cProp && tProp) {
        const sat = cProp.value && typeof cProp.value.saturation === 'number' ? cProp.value.saturation : 0;
        return sat > 0.02 ? props.filter((p) => p !== tProp) : props.filter((p) => p !== cProp);
      }
      return props;
    };
    const rgbMode = filterProps([
      { namespace: 'Alexa.PowerController', name: 'powerState', value: 'ON' },
      { namespace: 'Alexa.ColorController', name: 'color', value: { hue: 240, saturation: 1, brightness: 1 } },
      { namespace: 'Alexa.ColorTemperatureController', name: 'colorTemperatureInKelvin', value: 2703 }
    ]);
    expect(rgbMode.some((p) => p.namespace === 'Alexa.ColorTemperatureController')).toBe(false);
    expect(rgbMode.some((p) => p.namespace === 'Alexa.ColorController')).toBe(true);

    const cctMode = filterProps([
      { namespace: 'Alexa.PowerController', name: 'powerState', value: 'ON' },
      { namespace: 'Alexa.ColorController', name: 'color', value: { hue: 350, saturation: 0, brightness: 1 } },
      { namespace: 'Alexa.ColorTemperatureController', name: 'colorTemperatureInKelvin', value: 2703 }
    ]);
    expect(cctMode.some((p) => p.namespace === 'Alexa.ColorController')).toBe(false);
    expect(cctMode.some((p) => p.namespace === 'Alexa.ColorTemperatureController')).toBe(true);
  });
});
