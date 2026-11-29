/* global Buffer */
// Converts a HAP camera's AAC-ELD audio to Opus for Alexa, with Homebridge's ffmpeg (ffmpeg-for-homebridge).
//
//   camera --SRTP AAC-ELD--> ffmpeg (decrypt, libfdk_aac decode, libopus encode) --RTP Opus--> local socket --> onRtp
//
// HAP never sends the camera's AudioSpecificConfig, so the stream is always requested at 16 kHz, mono,
// whose ELD config every HAP camera and controller shares.
const process = require('process');
const { spawn, spawnSync } = require('child_process');
const debug = require('debug')('alexa:camera:transcoder');
const { bindSocket, freePort } = require('./udp.js');

const AAC_ELD_16K_CONFIG = 'F8F0212C00BC00';
const OPUS_PAYLOAD_TYPE = 111;

let ffmpeg; // { path, fdk } once probed, null when no ffmpeg is usable

/**
 * The ffmpeg to use: Homebridge's build when its binary is installed, else one on the PATH.
 * @returns {{path: string, fdk: boolean} | null}
 */
function findFfmpeg() {
  if (ffmpeg !== undefined) {
    return ffmpeg;
  }
  ffmpeg = null;
  let bundled;
  try {
    bundled = require('ffmpeg-for-homebridge');
  } catch (err) {
    debug('ffmpeg-for-homebridge not installed', err.message);
  }
  for (const candidate of [bundled, 'ffmpeg'].filter(Boolean)) {
    const probe = spawnSync(candidate, ['-hide_banner', '-decoders'], { encoding: 'utf8', timeout: 5000 });
    if (probe.status === 0 && /\blibopus\b/.test(spawnSync(candidate, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 5000 }).stdout || '')) {
      ffmpeg = { path: candidate, fdk: /\blibfdk_aac\b/.test(probe.stdout) };
      break;
    }
  }
  debug('ffmpeg', JSON.stringify(ffmpeg));
  return ffmpeg;
}

function sdp({ cameraAddress, port, payloadType, srtpKey, srtpSalt }) {
  return [
    'v=0',
    `o=- 0 0 IN IP4 ${cameraAddress}`,
    's=HAP camera audio',
    `c=IN IP4 ${cameraAddress}`,
    't=0 0',
    `m=audio ${port} RTP/SAVP ${payloadType}`,
    `a=rtpmap:${payloadType} MPEG4-GENERIC/16000/1`,
    `a=fmtp:${payloadType} profile-level-id=1;mode=AAC-hbr;sizelength=13;indexlength=3;indexdeltalength=3; config=${AAC_ELD_16K_CONFIG}`,
    `a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${Buffer.concat([srtpKey, srtpSalt]).toString('base64')}`,
    '',
  ].join('\n');
}

class AacEldToOpus {
  constructor({ log = () => { } } = {}) {
    this.log = log;
    this.stats = { packets: 0 };
  }

  static available() {
    return Boolean(findFfmpeg());
  }

  /**
   * Reserve the port the camera sends its audio to. Call before Setup Endpoints.
   * @param {string} address - the local address the camera sends to
   * @returns {Promise<number>}
   */
  async prepare(address) {
    this.port = await freePort(address);
    this.output = await bindSocket('127.0.0.1');
    return this.port;
  }

  /**
   * Start converting.
   * @param {object} options
   * @param {string} options.cameraAddress
   * @param {Buffer} options.srtpKey - the key the camera encrypts its audio with
   * @param {Buffer} options.srtpSalt
   * @param {number} [options.payloadType] - the camera's audio payload type
   * @param {function(Buffer): void} options.onRtp - each Opus RTP packet
   */
  start({ cameraAddress, srtpKey, srtpSalt, payloadType = 110, onRtp }) {
    const { path, fdk } = findFfmpeg();
    const outPort = this.output.address().port;
    this.output.on('message', (msg) => {
      if (msg.length > 1 && msg[1] >= 192 && msg[1] <= 223) {
        return; // ffmpeg's RTCP sender reports
      }
      this.stats.packets++;
      onRtp(msg);
    });
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostats',
      '-protocol_whitelist', 'pipe,udp,rtp,srtp,crypto',
      '-fflags', 'nobuffer', '-flags', 'low_delay', '-probesize', '32', '-analyzeduration', '0',
      ...(fdk ? ['-c:a', 'libfdk_aac'] : []),
      '-f', 'sdp', '-i', 'pipe:0',
      '-map', '0:a', '-c:a', 'libopus', '-application', 'lowdelay', '-frame_duration', '20',
      '-ar', '48000', '-ac', '1', '-b:a', '32k',
      '-payload_type', String(OPUS_PAYLOAD_TYPE), '-f', 'rtp', `rtp://127.0.0.1:${outPort}?rtcpport=${outPort}&pkt_size=1200`,
    ];
    debug('starting', path, fdk ? 'libfdk_aac' : 'native aac decoder', this.port, '->', outPort);
    this.process = spawn(path, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    this.process.stderr.on('data', (data) => debug('ffmpeg', data.toString().trim()));
    this.process.on('exit', (code, signal) => {
      if (!this.stopped) {
        this.log('Camera audio converter stopped unexpectedly', code !== null ? code : signal);
      }
    });
    this.process.on('error', (err) => this.log('Camera audio converter failed to start', err.message));
    this.process.stdin.end(sdp({ cameraAddress, port: this.port, payloadType, srtpKey, srtpSalt }));
  }

  stop() {
    this.stopped = true;
    if (this.process) {
      this.process.kill('SIGKILL');
    }
    if (this.output) {
      this.output.close();
      this.output = undefined;
    }
    debug('stopped', this.stats);
  }
}

module.exports = { AacEldToOpus, findFfmpeg, sdp, AAC_ELD_16K_CONFIG };

// H.264 encoders to try for converted video, best first: the platform's hardware encoder, then libx264, which every
// Homebridge ffmpeg build has. args follow -c:v; decode are input options for hardware HEVC decoding.
const LIBX264 = { name: 'libx264', hardware: false, decode: [], args: ['-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline'] };
function videoEncoderCandidates(platform = process.platform, arch = process.arch) {
  const candidates = [];
  if (platform === 'darwin') {
    candidates.push({ name: 'h264_videotoolbox', hardware: true, decode: ['-hwaccel', 'videotoolbox'], args: ['-realtime', '1', '-profile:v', 'baseline'] });
  } else if (platform === 'linux' && arch === 'x64') {
    candidates.push({ name: 'h264_qsv', hardware: true, decode: [], args: ['-preset', 'veryfast', '-profile:v', 'baseline'] }); // Intel graphics
  } else if (platform === 'linux' && (arch === 'arm64' || arch === 'arm')) {
    candidates.push({ name: 'h264_v4l2m2m', hardware: true, decode: [], args: [] }); // Raspberry Pi 4; the Pi 5 has none
  }
  return candidates.concat(LIBX264);
}

// Weak hardware converting in software asks the camera for its small tier.
function prefersSmallTier(encoder, arch = process.arch) {
  return !encoder.hardware && (arch === 'arm64' || arch === 'arm');
}

let videoEncoder; // a promise of the encoder to use, once probed

// The first candidate that encodes a few test frames, probed once: an encoder can be listed and still fail, without its hardware.
function findVideoEncoder() {
  if (!videoEncoder) {
    videoEncoder = (async () => {
      const ffmpegFound = findFfmpeg();
      for (const candidate of videoEncoderCandidates()) {
        if (candidate === LIBX264 || !ffmpegFound) {
          break;
        }
        const works = await new Promise((resolve) => {
          const probe = spawn(ffmpegFound.path, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10', '-frames:v', '5',
            '-pix_fmt', 'yuv420p', '-c:v', candidate.name, ...candidate.args, '-f', 'null', '-'], { stdio: 'ignore' });
          const timer = setTimeout(() => probe.kill('SIGKILL'), 5000);
          probe.on('error', () => resolve(false));
          probe.on('exit', (code) => { clearTimeout(timer); resolve(code === 0); });
        });
        debug('video encoder probe', candidate.name, works ? 'works' : 'unavailable');
        if (works) {
          return candidate;
        }
      }
      return LIBX264;
    })();
  }
  return videoEncoder;
}

// Converts an iOS 27 camera's HEVC to the H.264 Alexa takes. The bridge decrypts the camera's SRTP (so it can answer
// with RTCP and keyframe requests itself) and hands plain RTP to ffmpeg on localhost; ffmpeg's H.264 RTP comes back to
// a local socket.
//
//   bridge --RTP HEVC--> ffmpeg (decode, libx264 encode) --RTP H.264--> local socket --> onRtp
// Also converts H.264 a camera sends at a size or level Alexa can't show (inputCodec 'H264', with scale).
class HevcToH264 {
  constructor({ log = () => { } } = {}) {
    this.log = log;
    this.stats = { in: 0, out: 0 };
  }

  static available() {
    return Boolean(findFfmpeg());
  }

  /**
   * @returns {Promise<{encoder: object, smallTier: boolean}>} the encoder chosen, and whether to ask for the camera's small tier
   */
  async prepare() {
    this.encoder = await findVideoEncoder();
    this.inPort = await freePort('127.0.0.1');
    this.socket = await bindSocket('127.0.0.1');
    return { encoder: this.encoder, smallTier: prefersSmallTier(this.encoder) };
  }

  /**
   * @param {object} options
   * @param {number} options.payloadType - the camera's HEVC payload type
   * @param {number} options.bitrate - H.264 bitrate, kbps
   * @param {number} options.fps - the tier's frame rate, for a keyframe every second
   * @param {function(Buffer): void} options.onRtp - each H.264 RTP packet
   */
  start(options) {
    this.options = options;
    this.socket.on('message', (msg) => {
      if (msg.length > 1 && msg[1] >= 192 && msg[1] <= 223) {
        return; // ffmpeg's RTCP sender reports
      }
      this.stats.out++;
      options.onRtp(msg);
    });
    this._spawn();
  }

  _spawn() {
    const { payloadType, bitrate = 1500, fps = 30, inputCodec = 'H265', scale } = this.options;
    const { path } = findFfmpeg();
    const outPort = this.socket.address().port;
    const encoder = this.encoder || LIBX264;
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostats',
      '-protocol_whitelist', 'pipe,udp,rtp',
      '-fflags', 'nobuffer', '-flags', 'low_delay', ...encoder.decode,
      '-f', 'sdp', '-i', 'pipe:0',
      '-map', '0:v', '-an', '-pix_fmt', 'yuv420p',
      // fit within the size asked, keeping the aspect ratio and even dimensions
      ...(scale ? ['-vf', `scale=${scale.width}:${scale.height}:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`] : []),
      '-c:v', encoder.name, ...encoder.args,
      '-g', String(fps), '-bf', '0', '-b:v', `${bitrate}k`, '-maxrate', `${bitrate}k`, '-bufsize', `${bitrate}k`,
      '-payload_type', '96', '-f', 'rtp', `rtp://127.0.0.1:${outPort}?rtcpport=${outPort}&pkt_size=1200`,
    ];
    const sdpText = ['v=0', 'o=- 0 0 IN IP4 127.0.0.1', 's=HAP camera video', 'c=IN IP4 127.0.0.1', 't=0 0',
      `m=video ${this.inPort} RTP/AVP ${payloadType}`, `a=rtpmap:${payloadType} ${inputCodec}/90000`,
      ...(inputCodec === 'H264' ? [`a=fmtp:${payloadType} packetization-mode=1`] : []), ''].join('\n');
    debug('starting video', path, encoder.name, this.inPort, '->', outPort, `${bitrate}k`);
    const started = Date.now();
    const child = spawn(path, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    this.process = child;
    child.stderr.on('data', (data) => debug('ffmpeg video', data.toString().trim()));
    child.on('exit', (code, signal) => {
      if (this.stopped || child !== this.process) {
        return;
      }
      // A hardware encoder that dies before producing anything falls back to libx264, here and for later views
      if (encoder.hardware && this.stats.out === 0 && Date.now() - started < 10000) {
        this.log('Camera video converter: ' + encoder.name + ' failed, using libx264');
        videoEncoder = Promise.resolve(LIBX264);
        this.encoder = LIBX264;
        this._spawn();
        return;
      }
      this.log('Camera video converter stopped unexpectedly', code !== null ? code : signal);
    });
    this.process.on('error', (err) => this.log('Camera video converter failed to start', err.message));
    this.process.stdin.end(sdpText);
  }

  // One plain HEVC RTP packet from the camera
  write(packet) {
    if (this.socket && !this.stopped) {
      this.stats.in++;
      this.socket.send(packet, this.inPort, '127.0.0.1');
    }
  }

  stop() {
    this.stopped = true;
    if (this.process) {
      this.process.kill('SIGKILL');
    }
    if (this.socket) {
      this.socket.close();
      this.socket = undefined;
    }
    debug('stopped video', this.stats);
  }
}

Object.assign(module.exports, { HevcToH264, VideoConverter: HevcToH264, videoEncoderCandidates, prefersSmallTier, findVideoEncoder });
