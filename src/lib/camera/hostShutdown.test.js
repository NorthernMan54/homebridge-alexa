/* global Buffer */
// Live tests 1 and 7, simulated: a live view is running when the camera's Homebridge shuts down, or when homebridge-alexa
// itself restarts. Everything is real except the camera (a fake HAP accessory streaming SRTP H.264) and Alexa (a werift
// peer): HapCameraStream, the bridge, the session manager, ffmpeg, and a logger that, like Homebridge's, fails when its
// methods are called off it.
const http = require('http');
const process = require('process');
const dgram = require('dgram');
const { RTCPeerConnection, RTCRtpCodecParameters, RtpHeader, SrtpSession } = require('werift');
const { spawnSync } = require('child_process');
const { CameraSessions } = require('./sessions.js');
const { createBridge, createStream, tlv } = require('./cameraUtils.js');

const PIN = '031-45-154';
const IIDS = { name: 'Driveway', aid: 2, setup: 21, selected: 20 };
// Supported Audio Stream Configuration offering AAC-ELD 16 kHz only, so the bridge runs its ffmpeg converter
const AAC_ELD_ONLY = tlv.encode(1, tlv.encode(1, 2, 2, tlv.encode(1, 1, 2, 0, 3, 1)), 2, 0).toString('base64');

// A classic HAP camera: answers Setup Endpoints, streams SRTP H.264 to the address it was given on START.
function fakeCameraHost() {
  const host = { sockets: new Set(), media: dgram.createSocket('udp4'), commands: [] };
  host.server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => body += c);
    req.on('end', () => {
      res.writeHead(req.method === 'PUT' ? 204 : 200, { 'Content-Type': 'application/hap+json' });
      if (req.method === 'GET') {
        const iid = Number(req.url.split('.')[1]);
        res.end(JSON.stringify({ characteristics: [{ aid: 2, iid, value: iid === 23 ? AAC_ELD_ONLY : host.setup }] }));
        return;
      }
      const write = JSON.parse(body).characteristics[0];
      const value = tlv.decode(Buffer.from(write.value, 'base64'));
      if (write.iid === IIDS.setup) {
        const address = tlv.decode(value[3]);
        const srtp = tlv.decode(value[4]);
        host.target = { address: address[2].toString(), port: address[3].readUInt16LE() };
        host.srtp = new SrtpSession({ keys: { localMasterKey: srtp[2], localMasterSalt: srtp[3], remoteMasterKey: srtp[2], remoteMasterSalt: srtp[3] }, profile: 1 });
        host.setup = tlv.encode(1, value[1], 2, 0, 3, tlv.encode(1, 0, 2, '127.0.0.1', 3, tlv.u16(host.media.address().port), 4, tlv.u16(host.media.address().port)),
          4, value[4], 5, value[5], 6, tlv.u32(4242), 7, tlv.u32(4343)).toString('base64');
      } else if (tlv.decode(value[1])[2][0] === 0) { // END
        host.commands.push(0);
        clearInterval(host.streaming);
      } else if (host.commands.push(tlv.decode(value[1])[2][0]) && tlv.decode(value[1])[2][0] === 1) { // START
        clearInterval(host.streaming);
        let sequenceNumber = 1, frame = 0;
        host.streaming = setInterval(() => {
          const payload = frame++ % 10 === 0 ? Buffer.from([0x65, 0x88, 0x84, 0x00]) : Buffer.from([0x41, 0x9a, 0x02, 0x00]);
          const header = new RtpHeader({ payloadType: 99, ssrc: 4242, sequenceNumber: sequenceNumber++, timestamp: frame * 3000, marker: true });
          host.media.send(host.srtp.encrypt(payload, header), host.target.port, host.target.address);
        }, 33);
      }
      res.end();
    });
  });
  host.server.on('connection', (socket) => {
    host.sockets.add(socket);
    socket.on('close', () => host.sockets.delete(socket));
  });
  // Shut down like a Homebridge process exiting: media stops, connections drop, the port refuses
  host.shutdown = () => new Promise((resolve) => {
    clearInterval(host.streaming);
    host.media.close();
    host.sockets.forEach((socket) => socket.destroy());
    host.server.close(resolve);
  });
  return new Promise((resolve) => host.media.bind(0, '127.0.0.1', () => host.server.listen(0, '127.0.0.1', () => {
    host.port = host.server.address().port;
    resolve(host);
  })));
}

function alexaPeer() {
  const pc = new RTCPeerConnection({
    iceServers: [], iceUseIpv6: false, bundlePolicy: 'max-bundle',
    codecs: {
      video: [new RTCRtpCodecParameters({ mimeType: 'video/H264', clockRate: 90000, parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' })],
      audio: [new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2 })],
    },
  });
  const received = { video: 0 };
  pc.addTransceiver('audio', { direction: 'recvonly' });
  pc.addTransceiver('video', { direction: 'recvonly' }).onTrack.subscribe((track) => track.onReceiveRtp.subscribe(() => received.video++));
  return { pc, received };
}

// Homebridge's logger: a callable whose methods use `this`, so calling one off the logger throws.
function homebridgeLikeLogger() {
  const lines = [];
  const log = (...args) => lines.push(['info', ...args]);
  log.prefix = 'Alexa';
  log.error = function (...args) { lines.push(['error', this.prefix, ...args]); };
  log.warn = function (...args) { lines.push(['warn', this.prefix, ...args]); };
  return { log, lines };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('a live view ends cleanly when the camera\'s Homebridge shuts down mid-stream', async () => {
  const host = await fakeCameraHost();
  const { log, lines } = homebridgeLikeLogger();
  const sessions = new CameraSessions({
    log,
    createStream: async (camera) => createStream({ host: '127.0.0.1', port: host.port, pin: PIN, camera }),
    createBridge: (context) => createBridge(Object.assign({ options: { hostOnly: true, mediaTimeout: 600 } }, context)),
  });
  const uncaught = [];
  const onUncaught = (err) => uncaught.push(err);
  process.on('uncaughtException', onUncaught);

  const alexa = alexaPeer();
  await alexa.pc.setLocalDescription(await alexa.pc.createOffer());
  const answer = await sessions.initiate({ sessionId: 's1', endpointId: 'ep1', camera: IIDS, offer: alexa.pc.localDescription.sdp });
  await alexa.pc.setRemoteDescription({ type: 'answer', sdp: answer });
  await wait(1200);
  expect(alexa.received.video).toBeGreaterThan(5); // the view is live
  expect(sessions.sessions.size).toBe(1);

  await host.shutdown(); // the camera's Homebridge goes away
  await wait(2000);

  expect(uncaught).toEqual([]); // nothing crashed Homebridge
  expect(sessions.sessions.size).toBe(0); // the watchdog ended the session, whose End to the camera was refused
  expect(lines.filter(([level]) => level === 'error')).toEqual([
    ['error', 'Alexa', 'Driveway camera:', expect.stringMatching(/^no video from the camera for \d+ s$/)],
    ['error', 'Alexa', 'Driveway camera:', 'the camera stopped streaming'],
  ]);

  process.removeListener('uncaughtException', onUncaught);
  await alexa.pc.close();
}, 20000);

// The converter needs an ffmpeg with libfdk_aac (Homebridge's) and libopus
function hasFfmpegWithFdk() {
  let bundled;
  try {
    bundled = require('ffmpeg-for-homebridge');
  } catch {
    // none installed: try the PATH
  }
  return [bundled, 'ffmpeg'].filter(Boolean).some((binary) => {
    const decoders = spawnSync(binary, ['-hide_banner', '-decoders'], { encoding: 'utf8', timeout: 5000 });
    const encoders = spawnSync(binary, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 5000 });
    return decoders.status === 0 && /\blibfdk_aac\b/.test(decoders.stdout) && /\blibopus\b/.test(encoders.stdout || '');
  });
}
const describeWithFfmpeg = hasFfmpegWithFdk() ? describe : describe.skip;
describeWithFfmpeg('homebridge-alexa restarting', () => {
  test('mid-view kills its ffmpeg at once and ends the camera stream', async () => {
  const host = await fakeCameraHost();
  const { log } = homebridgeLikeLogger();
  const sessions = new CameraSessions({
    log,
    createStream: async (camera) => createStream({ host: '127.0.0.1', port: host.port, pin: PIN, camera }),
    createBridge: (context) => createBridge(Object.assign({ options: { hostOnly: true } }, context)),
  });
  const alexa = alexaPeer();
  await alexa.pc.setLocalDescription(await alexa.pc.createOffer());
  const answer = await sessions.initiate({ sessionId: 's1', endpointId: 'ep1', camera: Object.assign({ audio: 23 }, IIDS), offer: alexa.pc.localDescription.sdp });
  await alexa.pc.setRemoteDescription({ type: 'answer', sdp: answer });
  await wait(1000);
  const converter = sessions.sessions.get('s1').bridge.bridge.audioConverter.process; // AAC-ELD -> Opus
  expect(converter.exitCode).toBeNull(); // running
  const exited = new Promise((resolve) => converter.on('exit', resolve));

  // What Homebridge's 'shutdown' event runs (alexaActions.shutdownCameras -> endAll), before the process exits
  const ending = sessions.endAll();
  expect(converter.killed).toBe(true); // killed before the shutdown handler returns, so none outlives Homebridge
  await ending;
  await exited;
  expect(sessions.sessions.size).toBe(0);
  expect(host.commands).toEqual([1, 0]); // START, then END: the camera stops streaming too

  await host.shutdown();
  await alexa.pc.close();
}, 20000);
});
