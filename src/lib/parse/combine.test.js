const messages = require('./messages.js');

const endpoint = (friendlyName, iid) => ({
  friendlyName,
  endpointId: friendlyName,
  cookie: { TurnOn: JSON.stringify({ aid: 1, iid, value: 1 }), ReportState: JSON.stringify([{ interface: 'Alexa.PowerController', aid: 1, iid }]) },
  capabilities: [{ interface: 'Alexa' }, { interface: `Test.${friendlyName}` }],
});
const discover = (combine) => {
  const log = Object.assign(jest.fn(), { error: jest.fn() });
  const response = { event: { payload: { endpoints: [endpoint('Living', 1), endpoint('Yamaha', 2), endpoint('Fan', 3)] } } };
  const endpoints = messages.combine({ combine, log }, response).event.payload.endpoints;
  return { log, names: endpoints.map(x => x.friendlyName), living: endpoints.find(x => x.friendlyName === 'Living') };
};

describe('combine', () => {
  test('moves the from devices into the into device', () => {
    const { names, living, log } = discover([{ into: 'Living', from: ['Yamaha'] }]);
    expect(names).toEqual(['Living', 'Fan']);
    expect(living.capabilities.map(x => x.interface)).toContain('Test.Yamaha');
    expect(log.error).not.toHaveBeenCalled();
  });

  test('accepts a single entry that is not in a list, and from as one name', () => {
    expect(discover({ into: 'Living', from: 'Yamaha' }).names).toEqual(['Living', 'Fan']);
  });

  test.each([
    ['without from', { into: 'Living' }],
    ['with an empty from', { into: 'Living', from: [] }],
    ['without into', { from: ['Yamaha'] }],
    ['that is empty', null],
    ['with from as a number', { into: 'Living', from: 7 }],
  ])('skips and logs an entry %s, and keeps every device', (_name, entry) => {
    const { names, log } = discover([entry, { into: 'Fan', from: ['Yamaha'] }]);
    expect(names).toEqual(['Living', 'Fan']);
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  test('keeps the from devices when into names no device', () => {
    const { names, log } = discover([{ into: 'Livng', from: ['Yamaha'] }]);
    expect(names).toEqual(['Living', 'Yamaha', 'Fan']);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining("'Livng'"));
  });

  test('logs a from name that matches no device', () => {
    const { names, log } = discover([{ into: 'Living', from: ['Yamha'] }]);
    expect(names).toEqual(['Living', 'Yamaha', 'Fan']);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining("'Yamha'"));
  });
});
