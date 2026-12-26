/* A blind's change events to Alexa must agree with what ReportState returns for the same position */
jest.mock('hap-node-client', () => ({ HAPNodeJSClient: jest.fn() }));
jest.mock('./camera/sessions.js', () => ({}));
jest.mock('./camera/cameraUtils.js', () => ({}));

const { Homebridges } = require('./parse/Homebridges.js');
const { alexaMessage, setHomebridge } = require('./alexaActions.js');
const { eventMessage } = require('./alexaMessages.js');

const uuid = (short) => `${short.padStart(8, '0')}-0000-1000-8000-0026BB765291`;
const characteristic = (iid, short, description, value, extra = {}) => ({
  iid, type: uuid(short), description, value, format: 'uint8', perms: ['pr', 'pw', 'ev'], ...extra
});

const CURRENT = 10;
const windowCovering = (position) => ({
  iid: 8,
  type: uuid('8C'),
  characteristics: [
    characteristic(9, '23', 'Name', 'Blind', { format: 'string', perms: ['pr'] }),
    characteristic(CURRENT, '6D', 'Current Position', position, { perms: ['pr', 'ev'] }),
    characteristic(11, '7C', 'Target Position', position),
    characteristic(12, '72', 'Position State', 2, { perms: ['pr', 'ev'] }),
  ],
});

const setup = (blind) => {
  const service = windowCovering(0);
  const accessory = {
    aid: 2,
    services: [{
      iid: 1,
      type: uuid('3E'),
      characteristics: [
        characteristic(3, '20', 'Manufacturer', 'Test', { format: 'string', perms: ['pr'] }),
        characteristic(4, '21', 'Model', 'Test', { format: 'string', perms: ['pr'] }),
        characteristic(5, '23', 'Name', 'Blind', { format: 'string', perms: ['pr'] }),
      ],
    }, service],
  };
  const options = { deviceListHandling: [], deviceList: [], combine: false, speakers: false, blind, routines: true };
  const homebridges = new Homebridges([{ ipAddress: '127.0.0.1', instance: { port: 1, txt: { md: 'hb', id: 'AA' } }, accessories: { accessories: [accessory] }, deviceID: 'AA', name: 'hb' }], options);
  const endpoint = homebridges.toAlexa(options, null).event.payload.endpoints[0];
  const values = {};
  const log = Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn(), info: jest.fn() });

  const report = (position) => new Promise((resolve) => {
    setHomebridge({
      HAPstatusByDeviceID: (_deviceID, query, callback) => {
        const ids = query.replace('?id=', '').split(',');
        callback(null, { characteristics: ids.map(id => ({ aid: 2, iid: Number(id.split('.')[1]), value: values[id.split('.')[1]] })) });
      },
    });
    values[CURRENT] = position;
    values[11] = position;
    const directive = { header: { namespace: 'Alexa', name: 'ReportState', messageId: '1', correlationToken: '2' }, endpoint: { endpointId: endpoint.endpointId, cookie: endpoint.cookie }, payload: {} };
    alexaMessage.call({ log }, { directive }, (_error, response) => {
      resolve(response.context.properties.find(x => x.namespace === 'Alexa.ContactSensor').value);
    });
  });
  const event = (position) => {
    const device = homebridges.toEvents(JSON.stringify({ deviceID: 'AA', aid: 2, iid: CURRENT }));
    const message = eventMessage({ deviceID: 'AA', aid: 2, iid: CURRENT, value: position, status: true }, device);
    return message.event.payload.change.properties[0].value;
  };
  return { report, event, endpoint };
};

describe.each([true, false])('Blind events with the blind setting %s', (blind) => {
  const { report, event, endpoint } = setup(blind);

  test('exposes the position as a contact sensor', () => {
    expect(endpoint.capabilities.map(x => x.interface)).toContain('Alexa.ContactSensor');
  });

  test.each([0, 1, 25, 50, 99, 100])('position %s agrees with ReportState', async (position) => {
    const reported = await report(position);
    expect(reported).toBe(position === 0 ? 'NOT_DETECTED' : 'DETECTED');
    expect(event(position)).toBe(reported);
  });
});
