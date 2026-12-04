// End-to-end check: a werift peer plays Alexa, offering H.264 receive-only video and Opus audio,
// and the real bridge answers it from the test camera (run `node camera.js` first).
//   node alexa-sim.js [host:port] [seconds]
'use strict';
const { RTCPeerConnection, RTCRtpCodecParameters } = require('werift');
const { createBridge, createStream } = require('../../src/lib/camera/cameraUtils.js');

// The level of an H.264 SPS and whether a payload is an IDR slice, alone or in a STAP-A or the first FU-A fragment
function h264StreamInfo(payload) {
  const sps = (payload[0] & 0x1f) === 7 ? 0 : (payload[0] & 0x1f) === 24 && (payload[3] & 0x1f) === 7 ? 3 : -1;
  return sps >= 0 && payload.length > sps + 3 ? { profile: payload[sps + 1], level: payload[sps + 3] } : undefined;
}
function isKeyframe(payload) {
  const type = payload[0] & 0x1f;
  return type === 5 || (type === 28 && (payload[1] & 0x80) !== 0 && (payload[1] & 0x1f) === 5) || (type === 24 && (payload[3] & 0x1f) === 5);
}

const [HOST, PORT] = (process.argv[2] || '127.0.0.1:51900').split(':');
const SECONDS = Number(process.argv[3] || 6);
const t0 = Date.now();
const log = (...a) => console.log(`[alexa-sim +${Date.now() - t0}ms]`, ...a);

// The camera's stream iids, classic (RTP Stream Management) or iOS 27 (Multi-Tier RTP Stream Management) form
async function cameraIids() {
  const res = await fetch(`http://${HOST}:${PORT}/accessories`, { headers: { authorization: '031-45-154' } });
  const type = (t) => t.padStart(8, '0').slice(0, 8);
  for (const accessory of (await res.json()).accessories) {
    for (const svc of accessory.services) {
      const iid = (t) => (svc.characteristics.find((c) => type(c.type) === t) || {}).iid;
      if (type(svc.type) === '00000110') {
        return { aid: accessory.aid, setup: iid('00000118'), selected: iid('00000117'), status: iid('00000120'), active: iid('000000B0'), audio: iid('00000115') };
      }
      if (type(svc.type) === '00008031') {
        return { form: 'tiers', aid: accessory.aid, setup: iid('00000118'), control: iid('00008045'), videoTiers: iid('00008043'), audioTiers: iid('00008044'), active: iid('00008041') };
      }
    }
  }
  throw new Error('No camera stream service found');
}

async function main() {
  // "Alexa"
  const alexa = new RTCPeerConnection({
    iceServers: [],
    bundlePolicy: 'max-bundle',
    codecs: {
      video: [new RTCRtpCodecParameters({ mimeType: 'video/H264', clockRate: 90000, rtcpFeedback: [{ type: 'nack' }, { type: 'nack', parameter: 'pli' }],
        parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' })],
      audio: [new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2 })],
    },
  });
  const received = { packets: 0, keyframes: 0, first: null, firstKey: null, audio: 0, levels: new Set() };
  alexa.addTransceiver('audio', { direction: 'recvonly' }).onTrack.subscribe((track) => {
    track.onReceiveRtp.subscribe(() => { if (!received.audio++) log('first audio packet'); });
  });
  const video = alexa.addTransceiver('video', { direction: 'recvonly' });
  video.onTrack.subscribe((track) => {
    track.onReceiveRtp.subscribe((rtp) => {
      received.packets++;
      if (!received.first) { received.first = Date.now(); log('first RTP packet, pt', rtp.header.payloadType); }
      const info = h264StreamInfo(rtp.payload);
      if (info) {
        received.levels.add(info.level / 10);
      }
      if (isKeyframe(rtp.payload)) {
        received.keyframes++;
        if (!received.firstKey) { received.firstKey = Date.now(); log('first keyframe'); }
      }
    });
  });
  alexa.connectionStateChange.subscribe((s) => log('alexa connection', s));
  await alexa.setLocalDescription(await alexa.createOffer());
  await new Promise((r) => { if (alexa.iceGatheringState === 'complete') r(); alexa.iceGatheringStateChange.subscribe((s) => s === 'complete' && r()); });
  const offer = alexa.localDescription.sdp;
  log('offer ready', offer.length, 'bytes');

  // The plugin side
  const camera = await cameraIids();
  log('camera form:', camera.form || 'classic');
  const stream = createStream({ host: HOST, port: Number(PORT), pin: '031-45-154', camera: Object.assign({ name: 'Test' }, camera) });
  const bridge = createBridge({ sessionId: 'sim', stream, log, options: { hostOnly: !process.env.STUN } });
  bridge.onConnectionState((state) => state === 'stalled' && log('bridge: camera stopped streaming, view would be ended'));
  const tOffer = Date.now();
  const answer = await bridge.answer(offer);
  log(`answer ready in ${Date.now() - tOffer}ms,`, answer.length, 'bytes,', (answer.match(/a=candidate/g) || []).length, 'candidates');
  log('answer video direction:', (answer.match(/m=video[\s\S]*?a=(sendonly|recvonly|sendrecv|inactive)/) || [])[1],
    '| audio direction:', (answer.match(/m=audio[\s\S]*?a=(sendonly|recvonly|sendrecv|inactive)/) || [])[1]);
  await alexa.setRemoteDescription({ type: 'answer', sdp: answer });
  await bridge.connected();

  await new Promise((r) => setTimeout(r, SECONDS * 1000));
  log('bridge stats', JSON.stringify(bridge.stats));
  log('H.264 levels Alexa received:', [...received.levels].join(', ') || 'none');
  log('alexa received', received.audio, 'audio packets,', received.packets, 'video packets,', received.keyframes, 'keyframe packets',
    received.first ? `first packet ${received.first - tOffer}ms after offer` : '',
    received.firstKey ? `first keyframe ${received.firstKey - tOffer}ms after offer` : '');
  await bridge.close();
  await stream.stop().catch((err) => log('stream stop failed (camera gone?):', err.message));
  await alexa.close();
  const audioSection = answer.includes('m=audio') ? answer.slice(answer.indexOf('m=audio')).split(/\r?\nm=/)[0] : '';
  const audioExpected = /a=sendonly/.test(audioSection);
  const ok = received.packets > 0 && received.keyframes > 0 && (audioExpected ? received.audio > 0 : received.audio === 0);
  log('audio', audioExpected ? 'expected' : 'not expected (camera offers no Opus)');
  log(ok ? 'RESULT: PASS' : 'RESULT: FAIL');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { log('ERROR', e.stack); process.exit(1); });
