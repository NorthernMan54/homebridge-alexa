// A test camera published in insecure mode (like `homebridge -I`), for alexa-sim.js.
// Streams an ffmpeg test pattern as H.264 over SRTP, with Opus or (AAC_ONLY=1) AAC-ELD audio.
'use strict';
const { spawn } = require('child_process');
const dgram = require('dgram');
const hap = require('@homebridge/hap-nodejs');
const { Accessory, Categories, CameraController, uuid, SRTPCryptoSuites, H264Profile, H264Level,
  AudioStreamingCodecType, AudioStreamingSamplerate, StreamRequestTypes } = hap;

const PORT = Number(process.env.CAM_PORT || 51900);
// Homebridge's ffmpeg build, which has libfdk_aac for AAC-ELD, as camera plugins use.
const FFMPEG = require('../../node_modules/ffmpeg-for-homebridge') || 'ffmpeg';
const PIN = '031-45-154';
hap.HAPStorage.setCustomStoragePath(__dirname + '/persist');

const sessions = {};

function freePort() {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.bind(0, () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

const delegate = {
  handleSnapshotRequest(request, cb) {
    const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=${request.width}x${request.height}`,
      '-frames:v', '1', '-f', 'mjpeg', '-']);
    const chunks = [];
    ff.stdout.on('data', (d) => chunks.push(d));
    ff.on('close', () => cb(undefined, Buffer.concat(chunks)));
  },
  async prepareStream(request, cb) {
    const localPort = await freePort();
    const ssrc = hap.CameraController.generateSynchronisationSource();
    sessions[request.sessionID] = { request, localPort, ssrc };
    console.log('[camera] prepareStream target=%s:%d', request.targetAddress, request.video.port);
    cb(undefined, {
      video: { port: localPort, ssrc, srtp_key: request.video.srtp_key, srtp_salt: request.video.srtp_salt },
      audio: { port: localPort + 2, ssrc: ssrc + 1, srtp_key: request.audio.srtp_key, srtp_salt: request.audio.srtp_salt },
    });
  },
  handleStreamRequest(request, cb) {
    const s = sessions[request.sessionID];
    if (request.type === StreamRequestTypes.START && s) {
      const v = request.video;
      const params = Buffer.concat([s.request.video.srtp_key, s.request.video.srtp_salt]).toString('base64');
      const a = request.audio;
      const audioParams = Buffer.concat([s.request.audio.srtp_key, s.request.audio.srtp_salt]).toString('base64');
      const encoder = a.codec === AudioStreamingCodecType.OPUS
        ? ['-c:a', 'libopus', '-application', 'lowdelay', '-frame_duration', String(a.packet_time)]
        : ['-c:a', 'libfdk_aac', '-profile:a', 'aac_eld', '-flags', '+global_header']; // as homebridge-camera-ffmpeg encodes it
      const audioOut = ['-map', '1:a', ...encoder,
        '-ar', String(a.sample_rate * 1000), '-ac', '1', '-b:a', `${a.max_bit_rate}k`, '-payload_type', String(a.pt), '-ssrc', String(s.ssrc + 1),
        '-f', 'rtp', '-srtp_out_suite', 'AES_CM_128_HMAC_SHA1_80', '-srtp_out_params', audioParams,
        `srtp://${s.request.targetAddress}:${s.request.audio.port}?rtcpport=${s.request.audio.port}&localrtcpport=${s.localPort + 2}&pkt_size=188`];
      // FORCE_SIZE=2560x1440 plays UniFi Protect serving its high channel whatever was asked (level 5.1)
      const size = process.env.FORCE_SIZE || `${v.width}x${v.height}`;
      const level = process.env.FORCE_SIZE ? ['-level:v', '5.1'] : [];
      const args = ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=${v.fps}`,
        '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
        '-map', '0:v', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline', ...level, '-pix_fmt', 'yuv420p',
        '-g', String(v.fps), '-b:v', `${v.max_bit_rate}k`, '-payload_type', String(v.pt), '-ssrc', String(s.ssrc),
        '-f', 'rtp', '-srtp_out_suite', 'AES_CM_128_HMAC_SHA1_80', '-srtp_out_params', params,
        `srtp://${s.request.targetAddress}:${s.request.video.port}?rtcpport=${s.request.video.port}&localrtcpport=${s.localPort}&pkt_size=${v.mtu}`,
        ...audioOut];
      console.log('[camera] START %dx%d@%d pt=%d audio=%s %dkHz', v.width, v.height, v.fps, v.pt, a.codec, a.sample_rate);
      s.ff = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'inherit'] });
      if (process.env.EXIT_AFTER) { // play a Homebridge shutting down mid-stream
        setTimeout(() => { console.log('[camera] exiting mid-stream'); s.ff.kill('SIGKILL'); process.exit(0); }, Number(process.env.EXIT_AFTER) * 1000);
      }
    } else if (request.type === StreamRequestTypes.STOP && s) {
      console.log('[camera] STOP');
      if (s.ff) s.ff.kill('SIGKILL');
      delete sessions[request.sessionID];
    }
    cb();
  },
};

const accessory = new Accessory('Spike Camera', uuid.generate('homebridge-alexa:camera-spike'));
accessory.configureController(new CameraController({
  cameraStreamCount: 2,
  delegate,
  streamingOptions: {
    supportedCryptoSuites: [SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
    video: {
      codec: { profiles: [H264Profile.BASELINE, H264Profile.MAIN], levels: [H264Level.LEVEL3_1, H264Level.LEVEL4_0] },
      resolutions: [[1280, 720, 30], [640, 360, 15]],
    },
    audio: {
      codecs: [
        // AAC_ONLY=1 plays a camera without Opus, which Alexa can't take untouched
        ...(process.env.AAC_ONLY ? [] : [{ type: AudioStreamingCodecType.OPUS, samplerate: [AudioStreamingSamplerate.KHZ_16, AudioStreamingSamplerate.KHZ_24] }]),
        { type: AudioStreamingCodecType.AAC_ELD, samplerate: AudioStreamingSamplerate.KHZ_16 },
      ],
    },
  },
}));

accessory.publish({
  username: 'CC:22:3D:E3:CE:F6', pincode: PIN, port: PORT, category: Categories.IP_CAMERA,
}, true /* allowInsecureRequest, as homebridge -I */);
console.log('[camera] published on port %d (insecure)', PORT);
