/* Discovers a simulated television, then controls it the way Alexa does */
jest.mock('hap-node-client', () => ({ HAPNodeJSClient: jest.fn() }));
jest.mock('./camera/sessions.js', () => ({}));
jest.mock('./camera/cameraUtils.js', () => ({}));

const { Homebridges } = require('./parse/Homebridges.js');
const { alexaSpeaker, alexaStepSpeaker, alexaPlaybackController, setHomebridge } = require('./alexaActions.js');

const uuid = (short) => `${short.padStart(8, '0')}-0000-1000-8000-0026BB765291`;
const characteristic = (iid, short, description, value, extra = {}) => ({
  iid, type: uuid(short), description, value, format: 'uint8', perms: ['pr', 'pw', 'ev'], ...extra
});
const info = [{
  iid: 1, type: uuid('3E'),
  characteristics: [
    characteristic(3, '20', 'Manufacturer', 'Test', { format: 'string', perms: ['pr'] }),
    characteristic(4, '21', 'Model', 'Test', { format: 'string', perms: ['pr'] }),
    characteristic(5, '23', 'Name', 'TV', { format: 'string', perms: ['pr'] }),
  ],
}];

const VOLUME = 21;
const SELECTOR = 22;
const REMOTE = 12;

// The speaker lists its characteristics in the given order
const setup = ({ speaker = ['volume', 'selector'], remote = {} } = {}) => {
  const parts = {
    volume: characteristic(VOLUME, '119', 'Volume', 40, { perms: ['pr', 'pw', 'ev'] }),
    selector: characteristic(SELECTOR, 'EA', 'Volume Selector', 0, { perms: ['pw'] }),
  };
  const accessory = {
    aid: 2,
    services: [...info, {
      iid: 10, type: uuid('D8'),
      characteristics: [
        characteristic(11, '23', 'Name', 'TV', { format: 'string', perms: ['pr'] }),
        characteristic(REMOTE, 'E1', 'Remote Key', 0, { perms: ['pw'], ...remote }),
        characteristic(13, 'B0', 'Active', 1),
      ],
    }, {
      iid: 20, type: uuid('113'),
      characteristics: [
        characteristic(23, '23', 'Name', 'TV Speaker', { format: 'string', perms: ['pr'] }),
        ...speaker.map(x => parts[x]),
      ],
    }],
  };
  const options = { deviceListHandling: [], deviceList: [], combine: false, speakers: false };
  const homebridges = new Homebridges([{ ipAddress: '127.0.0.1', instance: { port: 1, txt: { md: 'hb', id: 'AA' } }, accessories: { accessories: [accessory] }, deviceID: 'AA', name: 'hb' }], options);
  const endpoint = homebridges.toAlexa(options, null).event.payload.endpoints.find(x => x.displayCategories.includes('TV'));

  const values = { [VOLUME]: 40 };
  const writes = [];
  setHomebridge({
    HAPcontrolByDeviceID: (_deviceID, body, callback) => {
      const { characteristics } = JSON.parse(body);
      characteristics.forEach(({ iid, value }) => {
        writes.push([iid, value]);
        if (iid === VOLUME) {
          values[iid] = value;
        }
      });
      callback(null, null);
    },
    HAPstatusByDeviceID: (_deviceID, query, callback) => {
      const [, iid] = query.replace('?id=', '').split('.');
      callback(null, { characteristics: [{ aid: 2, iid: Number(iid), value: values[iid] }] });
    },
  });
  const log = Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn(), info: jest.fn() });
  const send = (handler, namespace, name, payload) => new Promise((resolve) => {
    const directive = { header: { namespace, name, messageId: '1', correlationToken: '2' }, endpoint: { endpointId: endpoint.endpointId, cookie: endpoint.cookie }, payload };
    handler.call({ log }, { directive }, (_error, response) => resolve(response));
  });
  return {
    endpoint, writes, values,
    operations: endpoint.capabilities.find(x => x.interface === 'Alexa.PlaybackController')?.supportedOperations,
    adjust: volume => send(alexaSpeaker, 'Alexa.Speaker', 'AdjustVolume', { volume, volumeDefault: false }),
    step: volumeSteps => send(alexaStepSpeaker, 'Alexa.StepSpeaker', 'AdjustVolume', { volumeSteps, volumeStepsDefault: false }),
    playback: name => send(alexaPlaybackController, 'Alexa.PlaybackController', name, {}),
  };
};

describe('A television speaker with Volume and Volume Selector', () => {
  test.each([
    ['Volume first', ['volume', 'selector']],
    ['Volume Selector first', ['selector', 'volume']],
  ])('"turn it up by 10" changes the Volume (%s)', async (_name, speaker) => {
    const { adjust, writes } = setup({ speaker });
    await adjust(10);
    expect(writes).toEqual([[VOLUME, 50]]);
  });

  test.each([
    ['Volume first', ['volume', 'selector']],
    ['Volume Selector first', ['selector', 'volume']],
  ])('"volume up" steps the Volume Selector and leaves the Volume alone (%s)', async (_name, speaker) => {
    const { step, writes } = setup({ speaker });
    await step(1);
    expect(writes).toEqual([[SELECTOR, 0]]);
    await step(-1);
    expect(writes[1]).toEqual([SELECTOR, 1]);
  });

  test('"set the volume" is unchanged', () => {
    const { endpoint } = setup();
    expect(JSON.parse(endpoint.cookie.SetVolume).iid).toBe(VOLUME);
  });

  test('a speaker with only a Volume Selector keeps its AdjustVolume cookie', () => {
    const { endpoint } = setup({ speaker: ['selector'] });
    expect(JSON.parse(endpoint.cookie.AdjustVolume).iid).toBe(SELECTOR);
    expect(endpoint.cookie.StepAdjustVolume).toBeUndefined();
  });
});

describe('Rewind', () => {
  test('is offered, and sends the Rewind remote key', async () => {
    const { operations, playback, writes } = setup();
    expect(operations).toContain('Rewind');
    const response = await playback('Rewind');
    expect(response.event.header.name).toBe('Response');
    expect(writes).toEqual([[REMOTE, 0]]);
  });

  test.each([
    ['valid-values', { 'valid-values': [4, 5, 8, 9, 11] }],
    ['valid-values-range', { 'valid-values-range': [4, 11] }],
  ])('is not offered when the TV does not support it (%s)', (_name, remote) => {
    const { operations, endpoint } = setup({ remote });
    expect(operations).toEqual(['Play', 'Pause', 'Stop', 'Next']);
    expect(endpoint.cookie.Rewind).toBeUndefined();
  });
});
