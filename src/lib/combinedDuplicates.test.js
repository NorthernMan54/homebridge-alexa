/* Combined devices on two bridges, and accessories sharing a name, built from made-up HomeKit accessories */
jest.mock('hap-node-client', () => ({ HAPNodeJSClient: jest.fn() }));
jest.mock('./camera/sessions.js', () => ({}));
jest.mock('./camera/cameraUtils.js', () => ({}));

const { Homebridges } = require('./parse/Homebridges.js');
const { alexaMessage, setHomebridge } = require('./alexaActions.js');

const uuid = (short) => `${short.padStart(8, '0')}-0000-1000-8000-0026BB765291`;
const characteristic = (iid, short, description, value, extra = {}) => ({
  iid, type: uuid(short), description, value, format: 'uint8', perms: ['pr', 'pw', 'ev'], ...extra
});
const info = (name) => ({
  iid: 1,
  type: uuid('3E'),
  characteristics: [
    characteristic(3, '20', 'Manufacturer', 'Test', { format: 'string', perms: ['pr'] }),
    characteristic(4, '21', 'Model', 'Test', { format: 'string', perms: ['pr'] }),
    characteristic(5, '23', 'Name', name, { format: 'string', perms: ['pr'] }),
  ],
});
const lightbulb = (name, on = 1) => ({
  iid: 8,
  type: uuid('43'),
  characteristics: [
    characteristic(9, '23', 'Name', name, { format: 'string', perms: ['pr'] }),
    characteristic(10, '25', 'On', on, { format: 'bool' }),
  ],
});
const sensor = (name, temperature) => ({
  iid: 8,
  type: uuid('8A'),
  characteristics: [
    characteristic(9, '23', 'Name', name, { format: 'string', perms: ['pr'] }),
    characteristic(10, '11', 'Current Temperature', temperature, { format: 'float', perms: ['pr', 'ev'] }),
  ],
});
const accessory = (aid, name, service) => ({ aid, services: [info(name), service] });
const bridge = (id, accessories) => ({ ipAddress: '127.0.0.1', instance: { port: 1, txt: { md: 'hb' + id, id } }, accessories: { accessories }, deviceID: id, name: 'hb' + id });
const options = (extra = {}) => ({ deviceListHandling: [], deviceList: [], combine: false, speakers: false, thermostatTurnOn: 0, ...extra });
const log = Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn(), info: jest.fn() });

describe('combine across two Homebridge bridges', () => {
  test('ReportState returns the state of both bridges', async () => {
    const opts = options({ combine: { into: 'Lamp', from: ['Probe'] } });
    const homebridges = new Homebridges([
      bridge('AA', [accessory(2, 'Lamp', lightbulb('Lamp'))]),
      bridge('BB', [accessory(2, 'Probe', sensor('Probe', 21))]),
    ], opts);
    const endpoints = homebridges.toAlexa(opts, null).event.payload.endpoints;
    expect(endpoints).toHaveLength(1);
    const endpoint = endpoints[0];

    const queried = [];
    setHomebridge({
      HAPstatusByDeviceID: (deviceID, query, callback) => {
        queried.push(deviceID);
        const ids = query.replace('?id=', '').split(',');
        callback(null, { characteristics: ids.map(id => ({ aid: 2, iid: Number(id.split('.')[1]), value: deviceID === 'AA' ? 1 : 21 })) });
      },
    });
    const directive = { header: { namespace: 'Alexa', name: 'ReportState', messageId: '1', correlationToken: '2' }, endpoint: { endpointId: endpoint.endpointId, cookie: endpoint.cookie }, payload: {} };
    const response = await new Promise(resolve => alexaMessage.call({ log }, { directive }, (_e, r) => resolve(r)));

    expect(queried.sort()).toEqual(['AA', 'BB']);
    const names = response.context.properties.map(x => x.name);
    expect(names).toEqual(expect.arrayContaining(['powerState', 'temperature']));
  });
});

describe('accessories with the same name on one bridge', () => {
  const discover = (accessories) => new Homebridges([bridge('AA', accessories)], options()).toAlexa(options(), null).event.payload.endpoints;
  const single = discover([accessory(2, 'Lamp', lightbulb('Lamp'))])[0].endpointId;

  test('both are discovered with different endpoint IDs', () => {
    const ids = discover([accessory(2, 'Lamp', lightbulb('Lamp')), accessory(3, 'Lamp', lightbulb('Lamp'))]).map(x => x.endpointId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  test('the first keeps the endpoint ID it always had, and the IDs are stable', () => {
    const first = discover([accessory(2, 'Lamp', lightbulb('Lamp')), accessory(3, 'Lamp', lightbulb('Lamp'))]).map(x => x.endpointId);
    const again = discover([accessory(2, 'Lamp', lightbulb('Lamp')), accessory(3, 'Lamp', lightbulb('Lamp'))]).map(x => x.endpointId);
    expect(first).toContain(single);
    expect(again.sort()).toEqual(first.sort());
  });

  test('devices that are not duplicates keep their ID', () => {
    const ids = discover([accessory(2, 'Lamp', lightbulb('Lamp')), accessory(3, 'Fan', lightbulb('Fan'))]).map(x => x.endpointId);
    expect(ids).toContain(single);
    expect(ids).toHaveLength(2);
  });
});
