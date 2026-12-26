const { CameraSessions } = require('./sessions.js');
const { CameraError } = require('./cameraUtils.js');
const alexaActions = require('../alexaActions.js');

// The streams, tlv and bridge are camera-utils', and tested there; this tests the Alexa session lifecycle on top of them.

function fakes({ answer = async () => 'v=0 answer', createStream } = {}) {
  const calls = [];
  const stream = { stop: jest.fn(async () => calls.push('stream.stop')) };
  const bridge = {
    answer: jest.fn(answer),
    connected: jest.fn(async () => calls.push('bridge.connected')),
    close: jest.fn(async () => calls.push('bridge.close')),
  };
  const sessions = new CameraSessions({
    createStream: createStream || (async () => stream),
    createBridge: () => bridge,
    disconnectGrace: 50,
    answerTimeout: 50,
    connectTimeout: 100,
    maxSessions: 1,
  });
  return { sessions, stream, bridge, calls };
}

describe('CameraSessions', () => {
  test('answers, connects and ends a session', async () => {
    const { sessions, bridge, calls } = fakes();
    await expect(sessions.initiate({ sessionId: 's1', camera: {}, offer: 'v=0 offer' })).resolves.toBe('v=0 answer');
    expect(bridge.answer).toHaveBeenCalledWith('v=0 offer');
    await sessions.connected('s1');
    await sessions.end('s1');
    expect(calls).toEqual(['bridge.connected', 'bridge.close', 'stream.stop']);
    expect(sessions.sessions.size).toBe(0);
  });

  test('ends a session whose answer is too slow', async () => {
    const { sessions, calls } = fakes({ answer: () => new Promise((r) => setTimeout(() => r('late'), 200)) });
    await expect(sessions.initiate({ sessionId: 's1', camera: {}, offer: 'o' })).rejects.toMatchObject({ type: 'ENDPOINT_UNREACHABLE' });
    expect(calls).toEqual(['bridge.close', 'stream.stop']);
  });

  test('stops a stream that arrives after the session timed out', async () => {
    const stream = { stop: jest.fn(async () => { }) };
    const { sessions } = fakes({ createStream: () => new Promise((r) => setTimeout(() => r(stream), 100)) });
    await expect(sessions.initiate({ sessionId: 's1', camera: {}, offer: 'o' })).rejects.toMatchObject({ type: 'ENDPOINT_UNREACHABLE' });
    await new Promise((r) => setTimeout(r, 120));
    expect(stream.stop).toHaveBeenCalled();
  });

  test('ends a session Alexa never connects', async () => {
    const { sessions, calls } = fakes();
    await sessions.initiate({ sessionId: 's1', camera: {}, offer: 'o' });
    await new Promise((r) => setTimeout(r, 150));
    expect(calls).toEqual(['bridge.close', 'stream.stop']);
  });

  test('keeps a session whose WebRTC connects without SessionConnected, and ends it when WebRTC closes', async () => {
    const { sessions, bridge, calls } = fakes();
    let report;
    bridge.onConnectionState = (listener) => { report = listener; };
    await sessions.initiate({ sessionId: 's1', camera: {}, offer: 'o' });
    report('connected');
    await new Promise((r) => setTimeout(r, 150)); // past the connect timeout
    expect(calls).toEqual([]);
    report('closed');
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual(['bridge.close', 'stream.stop']);
    expect(sessions.sessions.size).toBe(0);
  });

  test('ends a session whose WebRTC stays disconnected, but not one that recovers', async () => {
    const { sessions, bridge, calls } = fakes();
    let report;
    bridge.onConnectionState = (listener) => { report = listener; };
    await sessions.initiate({ sessionId: 's1', camera: {}, offer: 'o' });
    report('connected');
    report('disconnected');
    await new Promise((r) => setTimeout(r, 20));
    report('connected'); // recovered within the grace period
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toEqual([]);
    report('disconnected');
    await new Promise((r) => setTimeout(r, 80));
    expect(calls).toEqual(['bridge.close', 'stream.stop']);
  });

  test('ends a session whose camera stopped streaming', async () => {
    const { sessions, bridge, calls } = fakes();
    let report;
    bridge.onConnectionState = (listener) => { report = listener; };
    await sessions.initiate({ sessionId: 's1', camera: {}, offer: 'o' });
    report('connected');
    report('stalled');
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual(['bridge.close', 'stream.stop']);
  });

  test('refuses to answer a session that ended while its answer was being built', async () => {
    let report;
    const { sessions, bridge, calls } = fakes({ answer: () => { report('closed'); return 'v=0 answer'; } });
    bridge.onConnectionState = (listener) => { report = listener; };
    await expect(sessions.initiate({ sessionId: 's1', camera: {}, offer: 'o' })).rejects.toMatchObject({ type: 'ENDPOINT_UNREACHABLE' });
    expect(calls).toEqual(['bridge.close', 'stream.stop']);
  });

  test('a repeated sessionId replaces the live session', async () => {
    const { sessions, calls } = fakes();
    await sessions.initiate({ sessionId: 's1', camera: {}, offer: 'o' });
    await expect(sessions.initiate({ sessionId: 's1', camera: {}, offer: 'o' })).resolves.toBe('v=0 answer');
    expect(calls).toEqual(['bridge.close', 'stream.stop']); // the first one's teardown, then the second is live
    expect(sessions.sessions.size).toBe(1);
    await sessions.endAll();
  });

  test('refuses sessions over the limit, and unknown sessions', async () => {
    const { sessions } = fakes();
    await sessions.initiate({ sessionId: 's1', camera: {}, offer: 'o' });
    await expect(sessions.initiate({ sessionId: 's2', camera: {}, offer: 'o' })).rejects.toMatchObject({ type: 'ENDPOINT_BUSY' });
    await expect(sessions.connected('nope')).rejects.toBeInstanceOf(CameraError);
    await sessions.endAll();
  });
});

describe('alexaRTCSessionController', () => {
  const log = Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn() });
  const plugin = { log, pin: '031-45-154' };
  const directive = (name, payload, cookie = { Camera: JSON.stringify({ deviceID: 'AA:BB', aid: 2, setup: 21, selected: 20 }) }) => ({
    directive: {
      header: { namespace: 'Alexa.RTCSessionController', name, messageId: 'm1', correlationToken: 'c1', payloadVersion: '3' },
      endpoint: { endpointId: 'ep1', cookie },
      payload,
    },
  });
  const run = (message) => new Promise((resolve) => alexaActions.alexaRTCSessionController.call(plugin, message, (err, response) => resolve(response)));

  beforeAll(() => alexaActions.setHomebridge({ mdnsCache: () => ({ 'AA:BB': { host: '127.0.0.1', port: 1 } }) }));

  test('answers ENDPOINT_UNREACHABLE when the homebridge instance is gone', async () => {
    const cookie = { Camera: JSON.stringify({ name: 'Porch', deviceID: 'CC:DD', aid: 2, setup: 21, selected: 20 }) };
    log.error.mockClear();
    const response = await run(directive('InitiateSessionWithOffer', { sessionId: 's1', offer: { format: 'SDP', value: 'v=0' } }, cookie));
    expect(response.event.header).toMatchObject({ namespace: 'Alexa', name: 'ErrorResponse', correlationToken: 'c1' });
    expect(response.event.payload.type).toBe('ENDPOINT_UNREACHABLE');
    const interpretation = 'can\'t reach the camera\'s Homebridge: it may be stopped, or not running in insecure mode (-I)';
    expect(response.event.payload.message).toBe(interpretation);
    // The raw cause first, then our reading of it, each naming the camera
    expect(log.error.mock.calls).toEqual([
      ['Porch camera:', 'InitiateSessionWithOffer', 'failed:', 'Homebridge CC:DD is not in the discovered instances'],
      ['Porch camera:', interpretation],
    ]);
  });

  test('logs the messages to and from Alexa in full under alexa:camera:messages', async () => {
    const createDebug = require('debug');
    const lines = [];
    const previous = { log: createDebug.log, namespaces: createDebug.disable() };
    createDebug.enable('alexa:camera:messages');
    createDebug.log = (...args) => lines.push(require('util').format(...args));
    const offer = 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=candidate:1 1 udp 2130706431 52.1.2.3 3478 typ host\r\n';
    const cookie = { Camera: JSON.stringify({ name: 'Porch', deviceID: 'CC:DD', aid: 2, setup: 21, selected: 20 }) };
    await run(directive('InitiateSessionWithOffer', { sessionId: 's1', offer: { format: 'SDP', value: offer } }, cookie));
    createDebug.log = previous.log;
    createDebug.enable(previous.namespaces);
    const text = lines.join('\n');
    expect(text).toContain('Porch camera: InitiateSessionWithOffer from Alexa');
    expect(text).toContain('"correlationToken":"c1"');
    expect(text).toContain('offer SDP:');
    expect(text).toContain('    a=candidate:1 1 udp 2130706431 52.1.2.3 3478 typ host');
    expect(text).toContain('Porch camera: ErrorResponse to Alexa');
    expect(text).toContain('"type":"ENDPOINT_UNREACHABLE"');
  });

  test('answers SessionDisconnected for any session', async () => {
    const response = await run(directive('SessionDisconnected', { sessionId: 's9' }));
    expect(response.event.header).toMatchObject({ namespace: 'Alexa.RTCSessionController', name: 'SessionDisconnected', correlationToken: 'c1' });
    expect(response.event.payload).toEqual({ sessionId: 's9' });
    expect(response.event.endpoint.endpointId).toBe('ep1');
  });

  test('refuses an endpoint that is not a camera', async () => {
    const response = await run(directive('SessionConnected', { sessionId: 's1' }, {}));
    expect(response.event.payload.type).toBe('INVALID_VALUE');
  });

  test('refuses an offer that is not SDP', async () => {
    const response = await run(directive('InitiateSessionWithOffer', { sessionId: 's1', offer: { format: 'XML', value: 'x' } }));
    expect(response.event.payload.type).toBe('INVALID_DIRECTIVE');
  });
});
