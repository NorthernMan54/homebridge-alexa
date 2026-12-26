/* Discovers a simulated thermostat or heater-cooler, then controls and reads it the way Alexa does */
jest.mock('hap-node-client', () => ({ HAPNodeJSClient: jest.fn() }));
jest.mock('./camera/sessions.js', () => ({}));
jest.mock('./camera/cameraUtils.js', () => ({}));

const { Homebridges } = require('./parse/Homebridges.js');
const { alexaMessage, alexaThermostatController, setHomebridge } = require('./alexaActions.js');

const uuid = (short) => `${short.padStart(8, '0')}-0000-1000-8000-0026BB765291`;
const characteristic = (iid, short, description, value, extra = {}) => ({
  iid, type: uuid(short), description, value, format: 'uint8', perms: ['pr', 'pw', 'ev'], ...extra
});

const ACTIVE = 10;
const MODE = 12;
const heaterCooler = ({ active = 1, mode = 1, ...extra } = {}) => ({
  iid: 8,
  type: uuid('BC'),
  characteristics: [
    characteristic(9, '23', 'Name', 'AC', { format: 'string', perms: ['pr'] }),
    characteristic(ACTIVE, 'B0', 'Active', active),
    characteristic(11, 'B1', 'Current Heater-Cooler State', 2, { perms: ['pr', 'ev'] }),
    characteristic(MODE, 'B2', 'Target Heater-Cooler State', mode, extra),
    characteristic(13, '11', 'Current Temperature', 20, { format: 'float', perms: ['pr', 'ev'] }),
    characteristic(14, 'D', 'Cooling Threshold Temperature', 25, { format: 'float' }),
    characteristic(15, '12', 'Heating Threshold Temperature', 19, { format: 'float' }),
  ],
});
const thermostat = ({ mode = 1, ...extra } = {}) => ({
  iid: 8,
  type: uuid('4A'),
  characteristics: [
    characteristic(9, '23', 'Name', 'Hall', { format: 'string', perms: ['pr'] }),
    characteristic(11, 'F', 'Current Heating Cooling State', 0, { perms: ['pr', 'ev'] }),
    characteristic(MODE, '33', 'Target Heating Cooling State', mode, extra),
    characteristic(13, '11', 'Current Temperature', 20, { format: 'float', perms: ['pr', 'ev'] }),
    characteristic(14, '35', 'Target Temperature', 21, { format: 'float' }),
  ],
});

const setup = (service) => {
  const accessory = {
    aid: 2,
    services: [{
      iid: 1,
      type: uuid('3E'),
      characteristics: [
        characteristic(3, '20', 'Manufacturer', 'Test', { format: 'string', perms: ['pr'] }),
        characteristic(4, '21', 'Model', 'Test', { format: 'string', perms: ['pr'] }),
        characteristic(5, '23', 'Name', 'AC', { format: 'string', perms: ['pr'] }),
      ],
    }, service],
  };
  const options = { deviceListHandling: [], deviceList: [], combine: false, speakers: false, thermostatTurnOn: 0 };
  const homebridges = new Homebridges([{ ipAddress: '127.0.0.1', instance: { port: 1, txt: { md: 'hb', id: 'AA' } }, accessories: { accessories: [accessory] }, deviceID: 'AA', name: 'hb' }], options);
  const endpoint = homebridges.toAlexa(options, null).event.payload.endpoints
    .find(({ capabilities }) => capabilities.some(x => x.interface === 'Alexa.ThermostatController'));

  const values = Object.fromEntries(service.characteristics.map(x => [x.iid, x.value]));
  const writes = [];
  setHomebridge({
    HAPcontrolByDeviceID: (_deviceID, body, callback) => {
      const { characteristics } = JSON.parse(body);
      characteristics.forEach(({ iid, value }) => {
        values[iid] = value;
      });
      writes.push(characteristics.map(({ iid, value }) => [iid, value]));
      callback(null, null);
    },
    HAPstatusByDeviceID: (_deviceID, query, callback) => {
      const ids = query.replace('?id=', '').split(',');
      // HomeKit rejects a read that names a characteristic twice (#572)
      if (new Set(ids).size !== ids.length) {
        callback(new Error('duplicate id'));
        return;
      }
      callback(null, { characteristics: ids.map(id => ({ aid: 2, iid: Number(id.split('.')[1]), value: values[id.split('.')[1]] })) });
    },
  });

  const log = Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn(), info: jest.fn() });
  const send = (handler, namespace, name, payload) => new Promise((resolve) => {
    const directive = { header: { namespace, name, messageId: '1', correlationToken: '2' }, endpoint: { endpointId: endpoint.endpointId, cookie: endpoint.cookie }, payload };
    handler.call({ log }, { directive }, (_error, response) => resolve(response));
  });

  return {
    writes,
    modes: endpoint.capabilities.find(x => x.interface === 'Alexa.ThermostatController').configuration.supportedModes,
    supported: endpoint.capabilities.find(x => x.interface === 'Alexa.ThermostatController').properties.supported.map(x => x.name),
    setMode: value => send(alexaThermostatController, 'Alexa.ThermostatController', 'SetThermostatMode', { thermostatMode: { value } }),
    report: async () => {
      const { context } = await send(alexaMessage, 'Alexa', 'ReportState', {});
      return Object.fromEntries(context.properties.map(x => [x.name, x.value]));
    },
  };
};

describe('Heater-cooler modes', () => {
  test.each([
    ['AUTO', 0],
    ['HEAT', 1],
    ['COOL', 2],
  ])('reports %s', async (expected, mode) => {
    const state = await setup(heaterCooler({ mode })).report();
    expect(state).toMatchObject({ thermostatMode: expected, powerState: 'ON' });
  });

  test.each([0, 1, 2])('reports OFF when it is not active in mode %s', async (mode) => {
    const state = await setup(heaterCooler({ active: 0, mode })).report();
    expect(state).toMatchObject({ thermostatMode: 'OFF', powerState: 'OFF' });
  });

  test('turns off with Active and keeps the mode', async () => {
    const { setMode, writes } = setup(heaterCooler());
    const response = await setMode('OFF');
    expect(writes).toEqual([[[ACTIVE, 0]]]);
    expect(response.event.header.name).toBe('Response');
  });

  test.each([
    ['AUTO', 0],
    ['HEAT', 1],
    ['COOL', 2],
  ])('sets %s and turns on', async (mode, value) => {
    const { setMode, writes, report } = setup(heaterCooler({ active: 0, mode: value === 1 ? 2 : 1 }));
    await setMode(mode);
    expect(writes).toEqual([[[ACTIVE, 1], [MODE, value]]]);
    expect(await report()).toMatchObject({ thermostatMode: mode, powerState: 'ON' });
  });

  test.each([
    ['all modes', {}, ['HEAT', 'COOL', 'AUTO', 'OFF']],
    ['cool only, from valid-values', { 'valid-values': [2] }, ['COOL', 'OFF']],
    ['heat only, from the range', { minValue: 1, maxValue: 1 }, ['HEAT', 'OFF']],
    ['cool only, from valid-values-range', { 'valid-values-range': [2, 2] }, ['COOL', 'OFF']],
  ])('offers %s', (_name, props, expected) => {
    const { modes, supported } = setup(heaterCooler(props));
    expect(modes).toEqual(expected);
    expect(supported.filter(x => x === 'thermostatMode')).toHaveLength(1);
  });

  test('rejects a mode the device does not have', async () => {
    const { setMode, writes } = setup(heaterCooler({ 'valid-values': [2] }));
    const response = await setMode('HEAT');
    expect(response.event.payload.type).toBe('INVALID_VALUE');
    expect(writes).toEqual([]);
  });
});

describe('Thermostat modes', () => {
  test.each([
    ['OFF', 0],
    ['HEAT', 1],
    ['COOL', 2],
    ['AUTO', 3],
  ])('sets and reports %s', async (mode, value) => {
    const { setMode, writes, report } = setup(thermostat({ mode: value === 1 ? 2 : 1 }));
    await setMode(mode);
    expect(writes).toEqual([[[MODE, value]]]);
    expect(await report()).toMatchObject({ thermostatMode: mode });
  });

  test.each([
    ['all modes', { minValue: 0, maxValue: 3 }, ['HEAT', 'COOL', 'AUTO', 'OFF']],
    ['heat only, from valid-values', { minValue: 0, maxValue: 3, 'valid-values': [0, 1] }, ['HEAT', 'OFF']],
    ['heat only, from the range', { minValue: 0, maxValue: 1 }, ['HEAT', 'OFF']],
    ['a thermostat that can\'t be turned off', { 'valid-values': [1, 2, 3] }, ['HEAT', 'COOL', 'AUTO']],
  ])('offers %s', (_name, props, expected) => {
    const { modes, supported } = setup(thermostat(props));
    expect(modes).toEqual(expected);
    expect(supported.filter(x => x === 'thermostatMode')).toHaveLength(1);
  });
});
