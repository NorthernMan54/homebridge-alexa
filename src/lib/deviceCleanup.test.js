"use strict";
jest.mock('hap-node-client', () => ({ HAPNodeJSClient: jest.fn() }));
jest.mock('./camera/sessions.js', () => ({}));
jest.mock('./camera/cameraUtils.js', () => ({}));
jest.mock('./alexaLocal.js', () => ({ alexaEvent: jest.fn() }));

const uuid = (short) => `${short}-0000-1000-8000-0026BB765291`;

function bridge(id, name) {
  const nameCharacteristic = { iid: 3, type: uuid('00000023'), description: 'Name', value: name };
  return {
    ipAddress: '127.0.0.1', deviceID: id, name, instance: { name, deviceID: id, txt: { id, md: name } },
    accessories: {
      accessories: [{
        aid: 2, services: [
          { iid: 1, type: uuid('0000003E'), characteristics: [{ iid: 2, type: uuid('00000020'), description: 'Manufacturer', value: 'Test' }, nameCharacteristic] },
          { iid: 8, type: uuid('00000049'), characteristics: [{ ...nameCharacteristic, iid: 9 }, { iid: 10, type: uuid('00000025'), description: 'On', value: 0, perms: ['pr', 'pw', 'ev'] }] },
        ]
      }]
    }
  };
}

describe('deviceCleanup across refreshes', () => {
  const one = bridge('AA:01', 'One');
  const two = bridge('BB:02', 'Two');
  let actions, alexaEvent, found, context, idTwo;

  const discover = (message) => {
    let response;
    actions.alexaDiscovery.call(context, message, (err, result) => { response = result; });
    return response.event.payload.endpoints;
  };
  const refresh = (...bridges) => { found = bridges; return discover(null); };
  const request = () => actions.validateEndpoint.call(context, { directive: { header: { name: 'TurnOn' }, endpoint: { endpointId: idTwo } } });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    actions = require('./alexaActions.js');
    alexaEvent = require('./alexaLocal.js').alexaEvent;
    alexaEvent.mockClear();
    actions.setHomebridge({ HAPaccessories: (callback) => callback(found), mdnsCache: () => ({}) });
    context = { deviceCleanup: true, events: false, log: Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn() }) };
    idTwo = refresh(one, two).find(endpoint => endpoint.friendlyName === 'Two').endpointId;
  });

  afterEach(() => jest.useRealTimers());

  test('keeps the devices of a bridge that misses two refreshes', () => {
    refresh(one);
    refresh(one);
    expect(request()).toBe(true);
    jest.advanceTimersByTime(31000);
    expect(alexaEvent).not.toHaveBeenCalled();
  });

  test('removes a device missing from three refreshes', () => {
    refresh(one);
    refresh(one);
    refresh(one);
    expect(request()).toBe(false);
    jest.advanceTimersByTime(31000);
    expect(alexaEvent.mock.calls[0][0].event.payload.endpoints).toEqual([{ endpointId: idTwo }]);
  });

  test('sends no delete report if the device comes back first', () => {
    refresh(one);
    refresh(one);
    refresh(one);
    expect(request()).toBe(false);
    refresh(one, two);
    jest.advanceTimersByTime(31000);
    expect(alexaEvent).not.toHaveBeenCalled();
    expect(request()).toBe(true);
  });

  test('does not count discoveries Alexa asks for as refreshes', () => {
    found = [one];
    for (let i = 0; i < 5; i++) {
      discover({ directive: { header: { namespace: 'Alexa.Discovery', name: 'Discover', messageId: '1' }, payload: {} } });
    }
    expect(request()).toBe(true);
  });

  test('removes nothing when no bridge is found at all', () => {
    refresh();
    refresh();
    refresh();
    expect(request()).toBe(true);
  });
});
