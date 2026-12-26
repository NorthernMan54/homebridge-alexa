"use strict";
jest.mock('hap-node-client', () => ({ HAPNodeJSClient: jest.fn() }));
jest.mock('./camera/sessions.js', () => ({}));
jest.mock('./camera/cameraUtils.js', () => ({}));

const actions = require('./alexaActions.js');
const { Service } = require('./parse/Service.js');

const SET_COLOR = { deviceID: 'HB', on: { aid: 12, iid: 10 }, hue: { aid: 12, iid: 14 }, saturation: { aid: 12, iid: 15 }, brightness: { aid: 12, iid: 11 } };
const ON = { aid: 12, iid: 10, value: 1 };

describe('Color lights', () => {
  let writes, currentValue;

  beforeEach(() => {
    writes = [];
    actions.setHomebridge({
      HAPcontrolByDeviceID: (deviceID, body, callback) => {
        writes.push(...JSON.parse(body).characteristics);
        callback(null, null);
      },
      HAPstatusByDeviceID: (deviceID, query, callback) => callback(null, { characteristics: [{ aid: 12, iid: 13, value: currentValue }] }),
    });
  });

  function send(handler, namespace, name, payload, cookie) {
    const context = { log: Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn() }) };
    let result;
    const cookies = Object.fromEntries(Object.entries(cookie).map(([key, value]) => [key, JSON.stringify(value)]));
    handler.call(context, { directive: { header: { namespace, name, messageId: '1', correlationToken: '1' }, endpoint: { endpointId: 'light', cookie: cookies }, payload } },
      (err, response) => { result = { err, response }; });
    expect(result.err).toBeNull();
    return result.response;
  }
  const temperature = (name, payload, range) => send(actions.alexaColorTemperatureController, 'Alexa.ColorTemperatureController', name, payload, { [name]: { deviceID: 'HB', aid: 12, iid: 13, ...range } });
  const color = (hue, saturation, cookie = {}) => send(actions.alexaColorController, 'Alexa.ColorController', 'SetColor', { color: { hue, saturation, brightness: 1 } }, { SetColor: SET_COLOR, ...cookie });

  test("discovery includes the light's color temperature range", () => {
    const service = new Service({
      iid: 8, type: '00000043-0000-1000-8000-0026BB765291', characteristics: [
        { iid: 10, type: '00000025', description: 'On', value: 1, perms: ['pr', 'pw', 'ev'] },
        { iid: 13, type: '000000CE', description: 'Color Temperature', value: 250, minValue: 153, maxValue: 370, perms: ['pr', 'pw', 'ev'] },
      ]
    }, { aid: 12, deviceID: 'HB', homebridge: 'Homebridge', id: 'x', name: 'Light', info: { Manufacturer: 'Test', Name: 'Light' }, options: {} });
    const { cookie } = service.toAlexa({ manufacturer: 'Test', homebridge: 'Homebridge', routines: false });
    expect(JSON.parse(cookie.SetColorTemperature)).toMatchObject({ aid: 12, iid: 13, minValue: 153, maxValue: 370 });
  });

  test.each([
    ['too warm', 2200, { minValue: 153, maxValue: 370 }, 370, 2703],
    ['too cool', 7000, { minValue: 153, maxValue: 370 }, 153, 6536],
    ['in range', 4000, { minValue: 153, maxValue: 370 }, 250, 4000],
    ['no range known', 2200, {}, 455, 2200],
  ])('SetColorTemperature - %s', (name, kelvin, range, mireds, reported) => {
    const response = temperature('SetColorTemperature', { colorTemperatureInKelvin: kelvin }, range);
    expect(writes).toEqual([{ aid: 12, iid: 13, value: mireds }]);
    expect(response.context.properties[0].value).toBe(reported);
  });

  test("'warmer' stops at the light's warmest", () => {
    currentValue = 350;
    temperature('DecreaseColorTemperature', {}, { minValue: 153, maxValue: 370 });
    expect(writes).toEqual([{ aid: 12, iid: 13, value: 370 }]);
  });

  test('white uses the color temperature when the light has one', () => {
    color(0, 0, { SetColorTemperature: { deviceID: 'HB', aid: 12, iid: 13, minValue: 153, maxValue: 370 } });
    expect(writes).toEqual([ON, { aid: 12, iid: 13, value: 250 }]);
  });

  test('white on a color only light clears the saturation and leaves the hue', () => {
    color(0, 0);
    expect(writes).toEqual([ON, { aid: 12, iid: 15, value: 0 }]);
  });

  test('a color sets hue and saturation', () => {
    color(240, 1, { SetColorTemperature: { deviceID: 'HB', aid: 12, iid: 13 } });
    expect(writes).toEqual([ON, { aid: 12, iid: 14, value: 240 }, { aid: 12, iid: 15, value: 100 }]);
  });
});
