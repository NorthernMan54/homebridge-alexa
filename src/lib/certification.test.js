/* Checks from the Homebridge certification review: no made-up states, no hidden failures, no PIN in errors */
jest.mock('hap-node-client', () => ({ HAPNodeJSClient: jest.fn() }));
jest.mock('./camera/sessions.js', () => ({}));
jest.mock('./camera/cameraUtils.js', () => ({}));

const { HAPNodeJSClient } = require('hap-node-client');
const { stateToProperties } = require('./parse/messages.js');
const { alexaResponse, alexaStateResponse } = require('./alexaMessages.js');
const { hapDiscovery, alexaPowerController, alexaMessage } = require('./alexaActions.js');

const AID = 1;
const state = (elements, values) => stateToProperties(
  { elements: elements.map(element => ({ aid: AID, ...element })) },
  Object.entries(values).map(([iid, value]) => ({ aid: AID, iid: Number(iid), value }))
);
const directive = (namespace, name, payload = {}, cookie = {}) => ({
  directive: { header: { namespace, name, messageId: 'id', correlationToken: 'token' }, endpoint: { endpointId: 'endpoint', cookie }, payload }
});

describe('states Homebridge does not know', () => {
  test.each([
    'Alexa.PowerController', 'Alexa.PowerLevelController', 'Alexa.RangeController', 'Alexa.ModeController', 'Alexa.Speaker',
    'Alexa.ColorTemperatureController', 'Alexa.TemperatureSensor', 'Alexa.ContactSensor', 'Alexa.MotionSensor',
    'Alexa.LockController', 'Alexa.ThermostatControllertargetSetpoint', 'Alexa.ThermostatControllerthermostatMode',
  ])('%s is left out without a value', (name) => {
    expect(state([{ interface: name, iid: 2 }], { 2: null })).toEqual([]);
    expect(state([{ interface: name, iid: 2 }], {})).toEqual([]);
  });

  test('an unknown lock is left out, a jammed one is reported', () => {
    expect(state([{ interface: 'Alexa.LockController', iid: 2 }], { 2: 3 })).toEqual([]);
    expect(state([{ interface: 'Alexa.LockController', iid: 2 }], { 2: 2 })[0].value).toBe('JAMMED');
  });

  test('0 and false are real values', () => {
    expect(state([{ interface: 'Alexa.PowerController', iid: 2 }], { 2: false })[0].value).toBe('OFF');
    expect(state([{ interface: 'Alexa.ModeController', iid: 2 }], { 2: 0 })[0].value).toBe('Position.Up');
  });

  test('a color without a hue is left out', () => {
    const color = { interface: 'Alexa.ColorController', hue: { aid: AID, iid: 2 }, saturation: { aid: AID, iid: 3 }, brightness: { aid: AID, iid: 4 } };
    expect(state([color], { 2: null, 3: 50 })).toEqual([]);
    expect(state([color], { 2: 120, 3: 50 })).toHaveLength(1);
  });

  test('a heater cooler without Active is left out instead of off', () => {
    expect(state([{ interface: 'Alexa.ThermostatControllerthermostatMode', iid: 2, activeIid: 3 }], { 2: 1, 3: null })).toEqual([]);
  });

  test('the other values of the device are still reported', () => {
    const properties = state([{ interface: 'Alexa.PowerController', iid: 2 }, { interface: 'Alexa.PowerLevelController', iid: 3 }], { 2: true, 3: null });
    expect(properties.map(({ name }) => name)).toEqual(['powerState']);
  });

  test('a device with nothing to report gets an error', () => {
    const response = alexaStateResponse([state([{ interface: 'Alexa.LockController', iid: 2 }], { 2: null })], directive('Alexa', 'ReportState'));
    expect(response.event.header.name).toBe('ErrorResponse');
    expect(response.event.payload.type).toBe('ENDPOINT_UNREACHABLE');
  });
});

test('a thermostat that is off is not reported as on when its setpoint comes first', () => {
  const properties = state([
    { interface: 'Alexa.ThermostatControllertargetSetpoint', iid: 2 },
    { interface: 'Alexa.ThermostatControllerthermostatMode', iid: 3 },
  ], { 2: 20, 3: 0 });
  expect(properties.find(({ name }) => name === 'powerState').value).toBe('OFF');
});

describe('commands with several parts', () => {
  const message = directive('Alexa.ThermostatController', 'SetThermostatMode', { thermostatMode: { value: 'HEAT' } });
  test.each([[[0, -70402]], [[-70402, 0]]])('statuses %j are a failure', (statuses) => {
    const response = alexaResponse(message, { characteristics: statuses.map(status => ({ status })) });
    expect(response.event.header.name).toBe('ErrorResponse');
    expect(response.event.payload.message).toBe('HAP Error -70402');
  });
  test('all parts succeeding is a success', () => {
    expect(alexaResponse(message, { characteristics: [{ status: 0 }, { status: 0 }] }).event.header.name).toBe('Response');
  });
});

describe('a rejected PIN', () => {
  const PIN = '031-45-154';
  const reject = (deviceID, body, callback) => callback(new Error('Homebridge auth failed, invalid PIN ' + PIN));
  const log = Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn() });
  const action = { deviceID: 'AA', aid: AID, iid: 2 };

  beforeEach(() => {
    HAPNodeJSClient.mockImplementation(() => ({ on: jest.fn(), HAPcontrolByDeviceID: reject, HAPstatusByDeviceID: reject, HAPeventByDeviceID: reject }));
    hapDiscovery({});
  });

  test.each([
    ['command', alexaPowerController, directive('Alexa.PowerController', 'TurnOn', {}, { TurnOn: JSON.stringify({ ...action, value: 1 }) })],
    ['state report', alexaMessage, directive('Alexa', 'ReportState', {}, { ReportState: JSON.stringify([{ ...action, interface: 'Alexa.PowerController' }]) })],
  ])('is not in the reply or log of a %s', async (name, handler, message) => {
    const response = await new Promise(resolve => handler.call({ log }, message, (err, reply) => resolve(reply ?? err)));
    expect(response.event.payload.message).toBe('Homebridge auth failed, invalid PIN');
    expect(JSON.stringify([log.mock.calls, log.error.mock.calls.map(args => args.map(String)), log.warn.mock.calls])).not.toContain(PIN);
  });
});
