/* global Buffer */
const http = require('http');
const tlv = require('./tlv.js');
const { HapCameraStream } = require('./hapStream.js');
const { CameraSessions } = require('./sessions.js');
const { CameraError } = require('./errors.js');
const alexaActions = require('../alexaActions.js');

describe('tlv', () => {
  test('round trips nested values', () => {
    const encoded = tlv.encode(1, 7, 2, 'abc', 3, tlv.encode(1, tlv.u16(5000)));
    const decoded = tlv.decode(encoded);
    expect(decoded[1][0]).toBe(7);
    expect(decoded[2].toString()).toBe('abc');
    expect(tlv.decode(decoded[3])[1].readUInt16LE()).toBe(5000);
  });

  test('fragments and joins values over 255 bytes', () => {
    const long = Buffer.alloc(600, 9);
    const encoded = tlv.encode(5, long, 6, 1);
    expect(encoded.length).toBe(600 + 3 * 2 + 3);
    expect(tlv.decode(encoded)[5]).toEqual(long);
  });
});

// A camera's RTP Stream Management service, as HAP-NodeJS serves it in insecure mode.
function fakeCamera() {
  // Supported Audio Stream Configuration: AAC-ELD 16 kHz, then Opus 16 and 24 kHz, as HAP-NodeJS writes it.
  const audioCodec = (type, rate) => tlv.encode(1, type, 2, tlv.encode(1, 1, 2, 0, 3, rate));
  const audioConfig = Buffer.concat([tlv.encode(1, audioCodec(2, 1)), Buffer.from([0, 0]), tlv.encode(1, audioCodec(3, 1)), Buffer.from([0, 0]),
    tlv.encode(1, audioCodec(3, 2)), tlv.encode(2, 0)]).toString('base64');
  // Knobs a test sets to make the camera misbehave: answer 'refused' or 'otherSession', putStatus, writeStatus, readBody.
  const state = { sockets: 0, writes: [], reads: [], setup: null, active: 1, audioConfig, answer: 'ok' };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => body += c);
    req.on('end', () => {
      if (req.headers.authorization !== '031-45-154') {
        res.writeHead(470); res.end(); return;
      }
      if (req.method === 'PUT') {
        const write = JSON.parse(body).characteristics[0];
        state.writes.push(write);
        if (state.putStatus) {
          res.writeHead(state.putStatus); res.end(); return;
        }
        if (state.writeStatus) {
          res.writeHead(207, { 'Content-Type': 'application/hap+json' });
          res.end(JSON.stringify({ characteristics: [{ aid: 2, iid: write.iid, status: state.writeStatus }] }));
          return;
        }
        if (write.iid === 21) {
          const request = tlv.decode(Buffer.from(write.value, 'base64'));
          const srtp = request[4];
          const session = state.answer === 'otherSession' ? Buffer.alloc(16, 9) : request[1];
          state.setup = state.answer === 'refused'
            ? tlv.encode(2, 2).toString('base64') // what HAP-NodeJS answers when it holds no answer for this connection
            : tlv.encode(1, session, 2, 0, 3, tlv.encode(1, 0, 2, '10.0.0.5', 3, tlv.u16(52000), 4, tlv.u16(52002)), 4, srtp, 5, srtp, 6, tlv.u32(1234), 7, tlv.u32(1235)).toString('base64');
        }
        res.writeHead(204); res.end();
      } else if (state.readBody !== undefined) {
        res.writeHead(200, { 'Content-Type': 'application/hap+json' });
        res.end(state.readBody);
      } else {
        const iid = Number(req.url.split('.')[1]);
        state.reads.push(iid);
        res.writeHead(200, { 'Content-Type': 'application/hap+json' });
        const value = iid === 26 ? state.active : iid === 23 ? state.audioConfig : state.setup;
        res.end(JSON.stringify({ characteristics: [{ aid: 2, iid, value }] }));
      }
    });
  });
  server.on('connection', () => state.sockets++);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port })));
}

describe('HapCameraStream', () => {
  let camera;
  beforeAll(async () => { camera = await fakeCamera(); });
  afterAll(() => camera.server.close());

  test('sets up, starts and stops a stream over one connection', async () => {
    const stream = new HapCameraStream({ host: '127.0.0.1', port: camera.port, pin: '031-45-154', camera: { aid: 2, setup: 21, selected: 20, active: 26 } });
    const key = Buffer.alloc(16, 1), salt = Buffer.alloc(14, 2);
    const setup = await stream.setup({ address: '10.0.0.9', videoPort: 40000, audioPort: 40002, srtpKey: key, srtpSalt: salt });
    expect(setup).toEqual({ address: '10.0.0.5', videoPort: 52000, audioPort: 52002, ssrc: 1234, audioSsrc: 1235, srtpKey: key, srtpSalt: salt, audioSrtpKey: key, audioSrtpSalt: salt });

    const request = tlv.decode(Buffer.from(camera.state.writes[0].value, 'base64'));
    const address = tlv.decode(request[3]);
    expect(address[2].toString()).toBe('10.0.0.9');
    expect(address[3].readUInt16LE()).toBe(40000);

    await stream.start({ width: 640, height: 360, fps: 15 });
    const start = tlv.decode(Buffer.from(camera.state.writes[1].value, 'base64'));
    const control = tlv.decode(start[1]);
    expect(control[1]).toEqual(stream.sessionId);
    expect(control[2][0]).toBe(1);
    const attributes = tlv.decode(tlv.decode(start[2])[3]);
    expect(attributes[1].readUInt16LE()).toBe(640);
    expect(tlv.decode(tlv.decode(start[2])[4])[2].readUInt32LE()).toBe(1234);

    await stream.stop();
    const stop = tlv.decode(tlv.decode(Buffer.from(camera.state.writes[2].value, 'base64'))[1]);
    expect(stop[2][0]).toBe(0);
    expect(camera.state.writes.map((w) => w.iid)).toEqual([21, 20, 20]);
    expect(camera.state.reads).toEqual([26, 21]);
    expect(camera.state.sockets).toBe(1);
  });

  test('reads the audio codecs a camera offers', async () => {
    const stream = new HapCameraStream({ host: '127.0.0.1', port: camera.port, pin: '031-45-154', camera: { aid: 2, setup: 21, selected: 20, audio: 23 } });
    await expect(stream.audioCodecs()).resolves.toEqual([{ codec: 'aac-eld', sampleRates: [16] }, { codec: 'opus', sampleRates: [16, 24] }]);
    await stream.stop();
    const noIid = new HapCameraStream({ host: '127.0.0.1', port: camera.port, pin: '031-45-154', camera: { aid: 2, setup: 21, selected: 20 } });
    await expect(noIid.audioCodecs()).resolves.toEqual([]);
  });

  test('starts with the audio codec asked for', async () => {
    const stream = new HapCameraStream({ host: '127.0.0.1', port: camera.port, pin: '031-45-154', camera: { aid: 2, setup: 21, selected: 20 } });
    await stream.setup({ address: '10.0.0.9', videoPort: 1, audioPort: 2, srtpKey: Buffer.alloc(16), srtpSalt: Buffer.alloc(14) });
    await stream.start({ audio: { codec: 'aac-eld', sampleRate: 16 } });
    const audio = tlv.decode(tlv.decode(Buffer.from(camera.state.writes[camera.state.writes.length - 1].value, 'base64'))[3]);
    expect(audio[1][0]).toBe(2);
    expect(tlv.decode(audio[2])[3][0]).toBe(1);
    expect(tlv.decode(audio[3])[2].readUInt32LE()).toBe(1235);
    await stream.stop();
  });

  test('refuses a camera whose streaming is turned off', async () => {
    camera.state.active = 0;
    const stream = new HapCameraStream({ host: '127.0.0.1', port: camera.port, pin: '031-45-154', camera: { aid: 2, setup: 21, selected: 20, active: 26 } });
    await expect(stream.setup({ address: '10.0.0.9', videoPort: 1, audioPort: 2, srtpKey: Buffer.alloc(16), srtpSalt: Buffer.alloc(14) })).rejects.toMatchObject({ type: 'ENDPOINT_UNREACHABLE' });
    await stream.stop();
    camera.state.active = 1;
  });

  describe('when the camera misbehaves', () => {
    const setupWith = async (knobs) => {
      Object.assign(camera.state, knobs);
      const stream = new HapCameraStream({ host: '127.0.0.1', port: camera.port, pin: '031-45-154', camera: { aid: 2, setup: 21, selected: 20 } });
      try {
        return await stream.setup({ address: '10.0.0.9', videoPort: 1, audioPort: 2, srtpKey: Buffer.alloc(16), srtpSalt: Buffer.alloc(14) });
      } finally {
        await stream.stop();
        Object.assign(camera.state, { answer: 'ok', putStatus: undefined, writeStatus: undefined, readBody: undefined });
      }
    };

    test('refuses a setup the camera answers with an error (HAP-NodeJS 2.4 beta over insecure mode)', async () => {
      await expect(setupWith({ answer: 'refused' })).rejects.toMatchObject({
        type: 'ENDPOINT_UNREACHABLE', raw: 'Setup Endpoints answered status 2 (error)', message: 'the camera\'s Homebridge didn\'t set up a stream',
      });
    });

    test('refuses a setup answered for another session', async () => {
      await expect(setupWith({ answer: 'otherSession' })).rejects.toMatchObject({
        message: 'the camera answered another controller\'s stream setup', raw: expect.stringMatching(/^Setup Endpoints answered for session 0909/),
      });
    });

    test('reports HTTP failures, refused writes and unreadable answers', async () => {
      await expect(setupWith({ putStatus: 500 })).rejects.toThrow('HAP PUT /characteristics returned HTTP 500');
      await expect(setupWith({ writeStatus: -70402 })).rejects.toThrow('HAP status -70402 (service communication failure) on 2.21');
      await expect(setupWith({ writeStatus: -70401 })).rejects.toMatchObject({
        raw: 'HAP status -70401 (insufficient privileges) on 2.21',
        message: 'the camera\'s Homebridge refused the request: it isn\'t running in insecure mode (-I), or its PIN doesn\'t match',
      });
      await expect(setupWith({ readBody: '{"characteristics":[{"aid":2,"iid":21,"status":-70409}]}' })).rejects.toThrow('HAP status -70409 (resource does not exist) on 2.21');
      await expect(setupWith({ readBody: 'not json' })).rejects.toThrow();
    });
  });

  test('rejects a wrong PIN', async () => {
    const stream = new HapCameraStream({ host: '127.0.0.1', port: camera.port, pin: '111-11-111', camera: { aid: 2, setup: 21, selected: 20 } });
    await expect(stream.setup({ address: '10.0.0.9', videoPort: 1, audioPort: 2, srtpKey: Buffer.alloc(16), srtpSalt: Buffer.alloc(14) })).rejects.toMatchObject({ type: 'ENDPOINT_UNREACHABLE', raw: 'HAP PUT /characteristics returned HTTP 470', message: expect.stringContaining('insecure mode (-I), or its PIN') });
    await stream.stop();
  });
});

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
