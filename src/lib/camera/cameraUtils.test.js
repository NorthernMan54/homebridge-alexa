// What homebridge-alexa asks of camera-utils' bridge, and how it reports a view that stalled or failed.
// camera-utils itself is tested in its own repository; here its bridge is replaced by one that records its options.
jest.mock('@homebridge/camera-utils/webrtc', () => {
  class WebRTCBridge {
    constructor(options) {
      this.options = options;
      this.listeners = [];
      this.stats = { videoPackets: 7, packetsLost: 1, nacked: 2, keyframes: 3, viewerKeyframeRequests: 4 };
      this.close = jest.fn(async () => { });
    }

    onConnectionState(listener) {
      this.listeners.push(listener);
    }

    emit(state) {
      this.listeners.forEach((listener) => listener(state));
    }
  }
  class HapCameraStream {
    constructor(options) {
      this.options = options;
    }
  }
  class TierCameraStream extends HapCameraStream { }
  class CameraError extends Error { }
  return { WebRTCBridge, HapCameraStream, TierCameraStream, CameraError, tlv: {} };
});

const { createBridge, createStream, DEFAULT_ICE_SERVERS, UNREACHABLE_HINT } = require('./cameraUtils.js');

// Like Homebridge's logger, whose methods fail when called off the logger
function homebridgeLikeLogger() {
  const lines = [];
  const log = (...args) => lines.push(['info', ...args]);
  log.prefix = 'Alexa';
  log.error = function (...args) { lines.push(['error', this.prefix, ...args]); };
  log.warn = function (...args) { lines.push(['warn', this.prefix, ...args]); };
  return { log, lines };
}

const bridgeFor = (options, log = jest.fn()) => createBridge({ sessionId: 's1', stream: { name: 'Driveway' }, log, options });

describe('createBridge options for camera-utils', () => {
  test('defaults to Google\'s STUN server, binds to the default route, and watches for an Echo that can\'t decode', () => {
    const { options } = bridgeFor({}).bridge;
    expect(options).toMatchObject({
      iceServers: DEFAULT_ICE_SERVERS,
      iceInterface: 'default-route',
      maxH264Level: 41,
      decodeTimeout: 10000,
      preferSmallVideo: true,
    });
  });

  test('takes the ICE servers from the config, and treats an empty list as not set', () => {
    const turn = [{ urls: 'turn:turn.example.com', username: 'u', credential: 'c' }];
    expect(bridgeFor({ iceServers: turn }).bridge.options.iceServers).toEqual(turn);
    expect(bridgeFor({ iceServers: [] }).bridge.options.iceServers).toEqual(DEFAULT_ICE_SERVERS);
  });

  test('hostOnly uses no ICE servers at all', () => {
    expect(bridgeFor({ hostOnly: true, iceServers: DEFAULT_ICE_SERVERS }).bridge.options.iceServers).toEqual([]);
  });

  test('passes the timeouts it is given', () => {
    expect(bridgeFor({ mediaTimeout: 400, decodeTimeout: 1000 }).bridge.options).toMatchObject({ mediaTimeout: 400, decodeTimeout: 1000 });
  });
});

describe('reporting', () => {
  test('a stall is two lines naming the camera, written on the logger', () => {
    const { log, lines } = homebridgeLikeLogger();
    bridgeFor({}, log).bridge.options.onStall('no video from the camera for 10 s', 'the camera stopped streaming');
    expect(lines).toEqual([
      ['error', 'Alexa', 'Driveway camera:', 'no video from the camera for 10 s'],
      ['error', 'Alexa', 'Driveway camera:', 'the camera stopped streaming'],
    ]);
  });

  test('a connection that fails before it connected says Alexa couldn\'t connect, with the UDP hint', () => {
    const { log, lines } = homebridgeLikeLogger();
    bridgeFor({}, log).bridge.emit('failed');
    expect(lines).toEqual([
      ['error', 'Alexa', 'Driveway camera:', 'Alexa couldn\'t connect to this host'],
      ['error', 'Alexa', 'Driveway camera:', UNREACHABLE_HINT],
    ]);
  });

  test('a connection that fails after it connected says it failed mid-view', () => {
    const { log, lines } = homebridgeLikeLogger();
    const bridge = bridgeFor({}, log);
    bridge.bridge.emit('connected');
    bridge.bridge.emit('failed');
    expect(lines[0]).toEqual(['error', 'Alexa', 'Driveway camera:', 'the connection to Alexa failed mid-view']);
  });

  test('a view that played logs one line when it ends, and one that never connected logs none', async () => {
    const played = homebridgeLikeLogger();
    const bridge = bridgeFor({}, played.log);
    bridge.bridge.emit('connected');
    await bridge.close();
    await bridge.close();
    expect(played.lines).toEqual([['info', 'Driveway camera:', 'live view ended after 0 s (7 video packets, 1 lost from the camera, 2 missed by Alexa, 3 keyframes, 4 keyframe requests)']]);
    expect(bridge.bridge.close).toHaveBeenCalledTimes(2);

    const never = homebridgeLikeLogger();
    await bridgeFor({}, never.log).close();
    expect(never.lines).toEqual([]);
  });

  test('notices and warnings from the bridge name the camera', () => {
    const { log, lines } = homebridgeLikeLogger();
    const { options } = bridgeFor({}, log).bridge;
    options.info('converting to 1280x720');
    options.warn('ffmpeg video stopped unexpectedly');
    expect(lines).toEqual([
      ['info', 'Driveway camera:', 'converting to 1280x720'],
      ['warn', 'Alexa', 'Driveway camera:', 'ffmpeg video stopped unexpectedly'],
    ]);
  });

  test('connected() resolves: Alexa doesn\'t always send SessionConnected, and the session manager calls it when it does', async () => {
    await expect(bridgeFor({}).connected()).resolves.toBeUndefined();
  });
});

describe('configured camera servers', () => {
  const serversFor = (iceServers) => {
    const { log, lines } = homebridgeLikeLogger();
    return { servers: bridgeFor({ iceServers }, log).bridge.options.iceServers, lines };
  };

  test('an empty row from the settings form means "not set"', () => {
    for (const iceServers of [undefined, [], [{}], [null], [{ urls: '' }], [{ urls: '  ', username: '' }]]) {
      expect(serversFor(iceServers)).toEqual({ servers: DEFAULT_ICE_SERVERS, lines: [] });
    }
  });

  test('keeps the usable servers beside an empty row', () => {
    const turn = { urls: 'turn:turn.example.com:3478', username: 'me', credential: 'secret' };
    expect(serversFor([{}, turn, { urls: 'stun:stun.example.com' }])).toEqual({ servers: [turn, { urls: 'stun:stun.example.com' }], lines: [] });
  });

  test('warns about a TURN server without its username or credential, without logging the credential', () => {
    const { servers, lines } = serversFor([{ urls: 'turns:turn.example.com', credential: 'secret' }]);
    expect(servers).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(lines[0].join(' ')).toMatch(/^warn .*turns:turn\.example\.com.*no username or credential/);
    expect(lines[0].join(' ')).not.toMatch('secret');
  });

  test('ignores a URL that isn\'t a STUN or TURN one, and says so', () => {
    const { servers, lines } = serversFor([{ urls: 'turn.example.com:3478' }]);
    expect(servers).toEqual(DEFAULT_ICE_SERVERS);
    expect(lines[0].join(' ')).toMatch(/must start with stun:, turn: or turns:/);
  });
});

describe('createStream', () => {
  const connection = { host: '10.0.0.2', port: 51826, pin: '031-45-154' };

  test('makes a classic stream for a classic camera, and a tier stream for the iOS 27 form', () => {
    const classic = createStream({ ...connection, camera: { name: 'Porch', aid: 2, setup: 21, selected: 20 } });
    const tiers = createStream({ ...connection, camera: { name: 'Porch', form: 'tiers', aid: 2, setup: 21, control: 22, videoTiers: 23, audioTiers: 24 } });
    expect(classic.constructor.name).toBe('HapCameraStream');
    expect(tiers.constructor.name).toBe('TierCameraStream');
  });

  test('names the stream after the camera', () => {
    expect(createStream({ ...connection, camera: { name: 'Porch', aid: 2, setup: 21, selected: 20 } }).options).toMatchObject({ host: '10.0.0.2', port: 51826, pin: '031-45-154', name: 'Porch' });
  });
});
