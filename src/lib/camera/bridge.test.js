const util = require('util');
/* global Buffer */
const dgram = require('dgram');
const crypto = require('crypto');
const { RTCPeerConnection, RTCRtpCodecParameters, RtpHeader, SrtpSession, SrtcpSession, RtcpPacketConverter } = require('werift');
const { createBridge, isKeyframe, h264StreamInfo } = require('./bridge.js');
const { AacEldToOpus } = require('./transcoder.js');
const { localAddressFor } = require('./udp.js');

describe('h264StreamInfo', () => {
  test('reads profile and level from an SPS, alone or in a STAP-A', () => {
    expect(h264StreamInfo(Buffer.from([0x67, 0x64, 0x00, 0x33, 0xac]))).toEqual({ profile: 100, level: 51 });
    expect(h264StreamInfo(Buffer.from([0x78, 0x00, 0x05, 0x67, 0x42, 0xe0, 0x1f, 0xac, 0x00, 0x02, 0x65, 0x88]))).toEqual({ profile: 66, level: 31 });
    expect(h264StreamInfo(Buffer.from([0x65, 0x88, 0x84, 0x00]))).toBeUndefined();
  });
});

describe('isKeyframe', () => {
  test('finds IDR slices in single, FU-A and STAP-A packets', () => {
    expect(isKeyframe(Buffer.from([0x65, 0x88]))).toBe(true); // IDR
    expect(isKeyframe(Buffer.from([0x41, 0x9a]))).toBe(false); // non-IDR
    expect(isKeyframe(Buffer.from([0x7c, 0x85, 0x00]))).toBe(true); // FU-A start of IDR
    expect(isKeyframe(Buffer.from([0x7c, 0x05, 0x00]))).toBe(false); // FU-A continuation
    expect(isKeyframe(Buffer.from([0x78, 0x00, 0x02, 0x67, 0x42, 0x00, 0x02, 0x65, 0x88]))).toBe(true); // STAP-A SPS + IDR
  });
});

// A HAP camera after Setup Endpoints: sends SRTP H.264 with the controller's key, takes SRTCP with its own.
// encryptsWithOwnKey plays an iOS 27 camera: media under the key it answers with, our RTCP under ours.
// sps: an SPS (profile, level) the camera sends in a STAP-A ahead of each keyframe
function fakeCamera({ codecs = [{ codec: 'opus', sampleRates: [16, 24] }], encryptsWithOwnKey = false, sps, loseKeyframes = false } = {}) {
  const ownKey = crypto.randomBytes(16), ownSalt = crypto.randomBytes(14);
  const camera = { host: '127.0.0.1', reports: [], timer: null, encryptsWithOwnKey };
  camera.audioCodecs = async () => codecs;
  camera.setup = ({ address, videoPort, srtpKey, srtpSalt }) => new Promise((resolve) => {
    camera.target = { address, videoPort };
    const [mediaKey, mediaSalt, rtcpKey, rtcpSalt] = encryptsWithOwnKey ? [ownKey, ownSalt, srtpKey, srtpSalt] : [srtpKey, srtpSalt, ownKey, ownSalt];
    const both = (k, sl) => ({ localMasterKey: k, localMasterSalt: sl, remoteMasterKey: k, remoteMasterSalt: sl });
    camera.srtp = new SrtpSession({ keys: both(mediaKey, mediaSalt), profile: 1 });
    camera.audioSrtp = new SrtpSession({ keys: both(mediaKey, mediaSalt), profile: 1 });
    camera.srtcp = new SrtcpSession({ keys: both(rtcpKey, rtcpSalt), profile: 1 });
    camera.socket = dgram.createSocket('udp4');
    camera.socket.on('message', (msg) => {
      RtcpPacketConverter.deSerialize(camera.srtcp.decrypt(msg)).forEach((packet) => camera.reports.push(packet));
    });
    camera.socket.bind(0, '127.0.0.1', () => resolve({
      address: '127.0.0.1', videoPort: camera.socket.address().port, audioPort: camera.socket.address().port,
      ssrc: 4242, audioSsrc: 4343, srtpKey: ownKey, srtpSalt: ownSalt, audioSrtpKey: ownKey, audioSrtpSalt: ownSalt,
    }));
  });
  camera.start = async (options) => {
    camera.startOptions = options;
    let sequenceNumber = 100, timestamp = 0, frame = 0, audioSequence = 1;
    camera.timer = setInterval(() => {
      const spsNal = sps && Buffer.from([0x67, sps.profile, 0x00, sps.level, 0xac]);
      const payload = frame % 10 === 0
        ? (spsNal ? Buffer.concat([Buffer.from([0x78, 0x00, spsNal.length]), spsNal, Buffer.from([0x00, 0x04, 0x65, 0x88, 0x84, 0x00])]) : Buffer.from([0x65, 0x88, 0x84, 0x00]))
        : Buffer.from([0x41, 0x9a, 0x02, 0x00]);
      const header = new RtpHeader({ payloadType: 99, ssrc: 4242, sequenceNumber: sequenceNumber++, timestamp: (timestamp += 3000), marker: true });
      if (!(loseKeyframes && frame % 10 === 0)) { // a lost keyframe still uses up its sequence number
        camera.socket.send(camera.srtp.encrypt(payload, header), camera.target.videoPort, camera.target.address);
      }
      const audioHeader = new RtpHeader({ payloadType: 110, ssrc: 4343, sequenceNumber: audioSequence++, timestamp: frame * 1600, marker: false });
      camera.socket.send(camera.audioSrtp.encrypt(Buffer.from([0xf8, 0xff, 0xfe]), audioHeader), camera.target.videoPort, camera.target.address);
      frame++;
    }, 33);
  };
  camera.stop = async () => {
    clearInterval(camera.timer);
    camera.socket.close();
  };
  return camera;
}

function alexaPeer() {
  const pc = new RTCPeerConnection({
    iceServers: [],
    iceUseIpv6: false,
    bundlePolicy: 'max-bundle',
    codecs: {
      video: [new RTCRtpCodecParameters({ mimeType: 'video/H264', clockRate: 90000, rtcpFeedback: [{ type: 'nack' }, { type: 'nack', parameter: 'pli' }],
        parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' })],
      audio: [new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2 })],
    },
  });
  const received = { packets: 0, keyframes: 0, audio: 0 };
  pc.addTransceiver('audio', { direction: 'recvonly' }).onTrack.subscribe((track) => {
    track.onReceiveRtp.subscribe(() => received.audio++);
  });
  const video = pc.addTransceiver('video', { direction: 'recvonly' });
  // Keep asking for a keyframe, as an Echo does while it can't decode
  const askForKeyframes = (ms) => {
    const timer = setInterval(() => received.ssrc && video.receiver.sendRtcpPLI(received.ssrc), 200);
    return new Promise((resolve) => setTimeout(() => resolve(clearInterval(timer)), ms));
  };
  video.onTrack.subscribe((track) => {
    track.onReceiveRtp.subscribe((rtp) => {
      received.ssrc = rtp.header.ssrc;
      received.packets++;
      received.payloadType = rtp.header.payloadType;
      if (isKeyframe(rtp.payload)) received.keyframes++;
    });
  });
  return { pc, received, askForKeyframes };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A STUN server that maps every client to 203.0.113.7 (a documentation address), as a router's public side would.
function fakeStunServer() {
  const MAGIC = 0x2112a442;
  const socket = dgram.createSocket('udp4');
  socket.on('message', (msg, rinfo) => {
    if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0001) return; // Binding Request
    const attribute = Buffer.alloc(12);
    attribute.writeUInt16BE(0x0020, 0); // XOR-MAPPED-ADDRESS
    attribute.writeUInt16BE(8, 2);
    attribute.writeUInt16BE(0x0001, 4); // IPv4
    attribute.writeUInt16BE(rinfo.port ^ (MAGIC >>> 16), 6);
    attribute.writeUInt32BE(((203 << 24 | 0 << 16 | 113 << 8 | 7) ^ MAGIC) >>> 0, 8);
    const header = Buffer.alloc(20);
    header.writeUInt16BE(0x0101, 0); // Binding Success
    header.writeUInt16BE(attribute.length, 2);
    msg.copy(header, 4, 4, 20); // magic cookie and transaction ID
    socket.send(Buffer.concat([header, attribute]), rinfo.port, rinfo.address);
  });
  return new Promise((resolve) => socket.bind(0, '127.0.0.1', () => resolve(socket)));
}

describe('WebRTCBridge', () => {
  test('forwards a camera\'s SRTP H.264 and Opus to an Alexa WebRTC peer', async () => {
    const alexa = alexaPeer();
    await alexa.pc.setLocalDescription(await alexa.pc.createOffer());
    const offer = alexa.pc.localDescription.sdp;

    const camera = fakeCamera();
    const bridge = createBridge({ sessionId: 'test', stream: camera, options: { hostOnly: true, video: { width: 640, height: 360, fps: 30 } } });
    const started = Date.now();
    const answer = await bridge.answer(offer);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(answer).toMatch(/a=candidate/);
    expect(answer).not.toMatch(/a=candidate:\S+ \d+ \S+ \d+ [0-9a-f:]*:[0-9a-f:]* /i); // IPv4 only
    expect(answer).toMatch(/m=video[\s\S]*a=sendonly/);
    expect(answer).toMatch(/m=audio[\s\S]*a=sendonly/);
    expect(answer).toMatch(/H264\/90000/);
    // Candidates on the default-route interface only: no Docker bridge, VPN or other virtual interface
    const routeAddress = await localAddressFor('8.8.8.8');
    const addresses = [...answer.matchAll(/a=candidate:\S+ \d+ \S+ \d+ (\S+) /g)].map((m) => m[1]);
    expect(new Set(addresses)).toEqual(new Set([routeAddress]));

    const debugLib = require('debug');
    const previous = { log: debugLib.log, namespaces: debugLib.disable() };
    debugLib.enable('alexa:camera:bridge');
    const lines = [];
    debugLib.log = (...args) => lines.push(util.format(...args));
    await alexa.pc.setRemoteDescription({ type: 'answer', sdp: answer });
    await bridge.connected();
    await wait(2000);
    debugLib.log = previous.log;
    debugLib.enable(previous.namespaces);
    expect(lines.some((line) => line.includes(`route test host ${routeAddress}:`))).toBe(true); // the pair ICE chose

    expect(bridge.stats.dropped).toBe(0);
    expect(alexa.received.packets).toBeGreaterThan(10);
    expect(alexa.received.keyframes).toBeGreaterThan(0);
    expect(alexa.received.audio).toBeGreaterThan(10);
    expect(camera.startOptions.audio).toEqual({ codec: 'opus', sampleRate: 24 });
    expect(camera.reports.some((r) => r.reports && r.reports[0].ssrc === 4242)).toBe(true);
    expect(camera.reports.some((r) => r.reports && r.reports[0].ssrc === 4343)).toBe(true);

    await bridge.close();
    await camera.stop();
    await alexa.pc.close();
  }, 15000);

  test('streams video alone from an AAC-ELD camera when no ffmpeg is usable', async () => {
    jest.spyOn(AacEldToOpus, 'available').mockReturnValue(false);
    const alexa = alexaPeer();
    await alexa.pc.setLocalDescription(await alexa.pc.createOffer());
    const camera = fakeCamera({ codecs: [{ codec: 'aac-eld', sampleRates: [16] }] });
    const bridge = createBridge({ sessionId: 'aac', stream: camera, options: { hostOnly: true } });
    const answer = await bridge.answer(alexa.pc.localDescription.sdp);
    expect(answer).toMatch(/m=audio[\s\S]*a=inactive/);
    await alexa.pc.setRemoteDescription({ type: 'answer', sdp: answer });
    await wait(1500);
    expect(camera.startOptions.audio).toEqual({ codec: 'aac-eld', sampleRate: 16 });
    expect(alexa.received.packets).toBeGreaterThan(10);
    expect(alexa.received.audio).toBe(0);
    jest.restoreAllMocks();
    await bridge.close();
    await camera.stop();
    await alexa.pc.close();
  }, 15000);

  test('starts nothing for a session closed while the camera was starting', async () => {
    const alexa = alexaPeer();
    await alexa.pc.setLocalDescription(await alexa.pc.createOffer());
    const camera = fakeCamera();
    let releaseStart;
    camera.start = () => new Promise((resolve) => { releaseStart = resolve; });
    const bridge = createBridge({ sessionId: 'closing', stream: camera, options: { hostOnly: true } });
    const answering = bridge.answer(alexa.pc.localDescription.sdp);
    while (!releaseStart) await wait(10);
    await bridge.close(); // Alexa disconnected, or the answer timed out
    releaseStart();
    await expect(answering).rejects.toMatchObject({ type: 'ENDPOINT_UNREACHABLE' });
    expect(bridge.rtcpTimer).toBeUndefined();
    await camera.stop();
    await alexa.pc.close();
  }, 15000);

  describe('ICE gathering with a STUN server', () => {
    const answerWith = async (iceServers) => {
      const alexa = alexaPeer();
      await alexa.pc.setLocalDescription(await alexa.pc.createOffer());
      const camera = fakeCamera();
      const bridge = createBridge({ sessionId: 'stun', stream: camera, options: { iceServers } });
      const started = Date.now();
      const answer = await bridge.answer(alexa.pc.localDescription.sdp);
      const took = Date.now() - started;
      await bridge.close();
      await camera.stop();
      await alexa.pc.close();
      return { answer, took };
    };

    test('answers as soon as the server-reflexive candidate arrives', async () => {
      const stun = await fakeStunServer();
      const { answer, took } = await answerWith([{ urls: `stun:127.0.0.1:${stun.address().port}` }]);
      stun.close();
      expect(answer).toMatch(/a=candidate:\S+ \d+ udp \d+ 203\.0\.113\.7 \d+ typ srflx/i);
      expect(took).toBeLessThan(2000); // well before the 2.5 s gathering cap
    }, 15000);

    test('answers with host candidates when the STUN server never replies', async () => {
      const silent = dgram.createSocket('udp4');
      await new Promise((resolve) => silent.bind(0, '127.0.0.1', resolve));
      const { answer, took } = await answerWith([{ urls: `stun:127.0.0.1:${silent.address().port}` }]);
      silent.close();
      expect(answer).toMatch(/typ host/);
      expect(answer).not.toMatch(/typ srflx/);
      expect(took).toBeGreaterThanOrEqual(1900); // waited out the STUN timeout
      expect(took).toBeLessThan(5000); // still inside Alexa's deadline
    }, 15000);
  });

  test('decrypts a camera that sends under its own key, and reports to it under ours (iOS 27 form)', async () => {
    const alexa = alexaPeer();
    await alexa.pc.setLocalDescription(await alexa.pc.createOffer());
    const camera = fakeCamera({ encryptsWithOwnKey: true });
    const bridge = createBridge({ sessionId: 'own-key', stream: camera, options: { hostOnly: true } });
    await alexa.pc.setRemoteDescription({ type: 'answer', sdp: await bridge.answer(alexa.pc.localDescription.sdp) });
    await wait(1500);
    expect(bridge.stats.dropped).toBe(0);
    expect(alexa.received.packets).toBeGreaterThan(10);
    expect(alexa.received.audio).toBeGreaterThan(10);
    expect(camera.reports.some((r) => r.reports && r.reports[0].ssrc === 4242)).toBe(true);
    await bridge.close();
    await camera.stop();
    await alexa.pc.close();
  }, 15000);

  async function decodeStall({ loseKeyframes, pliFor }) {
    const alexa = alexaPeer();
    await alexa.pc.setLocalDescription(await alexa.pc.createOffer());
    const camera = fakeCamera({ loseKeyframes });
    camera.camera = { name: 'Driveway' };
    const calls = [];
    const log = Object.assign(jest.fn(), { prefix: 'Alexa', error(...args) { calls.push([this.prefix, ...args]); }, warn() { } });
    const bridge = createBridge({ sessionId: 'decode', stream: camera, log, options: { hostOnly: true, decodeTimeout: 1000 } });
    const states = [];
    bridge.onConnectionState((state) => states.push(state));
    await alexa.pc.setRemoteDescription({ type: 'answer', sdp: await bridge.answer(alexa.pc.localDescription.sdp) });
    await bridge.connected();
    await wait(500);
    await alexa.askForKeyframes(pliFor);
    await wait(1500);
    await bridge.close();
    const result = { states, calls, stats: bridge.stats, info: log.mock.calls };
    await camera.stop();
    await alexa.pc.close();
    return result;
  }

  test('ends a view Alexa can\'t decode, saying the camera\'s video arrived with gaps', async () => {
    const { states, calls, stats } = await decodeStall({ loseKeyframes: true, pliFor: 2000 });
    expect(stats.lost).toBeGreaterThan(0);
    expect(states).toContain('stalled');
    expect(calls).toEqual([
      ['Alexa', 'Driveway camera:', expect.stringMatching(/^Alexa couldn't decode the video for \d+ s \(\d+ of \d+ camera packets lost on arrival/)],
      // Linux counts receive-buffer drops host-wide, so another socket's could make this the buffer explanation
      ['Alexa', 'Driveway camera:', expect.stringMatching(/reaching homebridge-alexa with gaps|receive buffer is too small/)],
    ]);
  }, 15000);

  test('ends a view Alexa can\'t decode, saying the camera\'s video arrived intact', async () => {
    const { states, calls, stats } = await decodeStall({ loseKeyframes: false, pliFor: 2000 });
    expect(stats.lost).toBe(0);
    expect(states).toContain('stalled');
    expect(calls[1]).toEqual(['Alexa', 'Driveway camera:', expect.stringMatching(/reached homebridge-alexa intact, but Alexa couldn't decode it/)]);
  }, 15000);

  test('keeps a view whose keyframe requests stop, as after a brief loss', async () => {
    const { states, calls, stats, info } = await decodeStall({ loseKeyframes: false, pliFor: 600 });
    expect(stats.plis).toBeGreaterThan(0);
    expect(states).not.toContain('stalled');
    expect(calls).toEqual([]);
    expect(info).toContainEqual(['Driveway camera:', expect.stringMatching(/^live view ended after \d+ s \(\d+ video packets, 0 lost from the camera, \d+ missed by Alexa, \d+ keyframes, \d+ keyframe requests\)$/)]);
  }, 15000);

  test('ends a view whose camera stops sending video', async () => {
    const alexa = alexaPeer();
    await alexa.pc.setLocalDescription(await alexa.pc.createOffer());
    const camera = fakeCamera();
    camera.camera = { name: 'Driveway' };
    // Like Homebridge's logger, whose methods fail when called off the logger
    const calls = [];
    const log = Object.assign(jest.fn(), { prefix: 'Alexa', error(...args) { calls.push([this.prefix, ...args]); } });
    const bridge = createBridge({ sessionId: 'stall', stream: camera, log, options: { hostOnly: true, mediaTimeout: 400 } });
    const states = [];
    bridge.onConnectionState((state) => states.push(state));
    await alexa.pc.setRemoteDescription({ type: 'answer', sdp: await bridge.answer(alexa.pc.localDescription.sdp) });
    await wait(300);
    expect(states).not.toContain('stalled'); // still streaming
    clearInterval(camera.timer); // the camera's Homebridge goes away
    await wait(1000);
    expect(states).toContain('stalled');
    expect(calls).toEqual([
      ['Alexa', 'Driveway camera:', expect.stringMatching(/^no video from the camera for \d+ s$/)],
      ['Alexa', 'Driveway camera:', 'the camera stopped streaming'],
    ]);
    await bridge.close();
    await camera.stop();
    await alexa.pc.close();
  }, 15000);

  describe('a classic camera whose H.264 Alexa can or can\'t decode', () => {
    const run = async (sps) => {
      const alexa = alexaPeer();
      await alexa.pc.setLocalDescription(await alexa.pc.createOffer());
      const camera = fakeCamera({ sps });
      camera.camera = { name: 'Side Door' };
      const log = Object.assign(jest.fn(), { error: jest.fn() });
      const bridge = createBridge({ sessionId: 'level', stream: camera, log, options: { hostOnly: true } });
      await alexa.pc.setRemoteDescription({ type: 'answer', sdp: await bridge.answer(alexa.pc.localDescription.sdp) });
      await wait(1500);
      const result = { converting: Boolean(bridge.videoTranscoder), info: bridge.stats.h264, logged: log.mock.calls.map((c) => c.join(' ')) };
      await bridge.close();
      await camera.stop();
      await alexa.pc.close();
      return result;
    };

    test('passes level 4.0 through untouched', async () => {
      const result = await run({ profile: 100, level: 40 });
      expect(result.info).toEqual({ profile: 100, level: 40 });
      expect(result.converting).toBe(false);
    }, 15000);

    test('converts level 5.1 (UniFi Protect\'s 2560x1440 channel) to the size asked', async () => {
      const result = await run({ profile: 100, level: 51 });
      expect(result.converting).toBe(true);
      expect(result.logged).toContain('Side Door camera: streams H.264 level 5.1, above the level 4.1 Alexa can show; converting to 1280x720');
    }, 15000);
  });
});
