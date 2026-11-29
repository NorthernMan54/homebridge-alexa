/* global Buffer */
// Starts and stops a stream from a camera in the iOS 27 form, through its Camera Multi-Tier RTP Stream Management
// service: Setup Endpoints as for the classic form, then RTP Streaming Control picks a tier and starts or ends it.
// The video is HEVC; the bridge converts it to the H.264 Alexa takes.
//
// HAP-NodeJS 2.4 serves this service only to paired connections, or, with the proposed change, to connections that
// passed the insecure-mode PIN check (see docs/Cameras.md).
const crypto = require('crypto');
const debug = require('debug')('alexa:camera:hap');
const tlv = require('./tlv.js');
const { CameraError } = require('./errors.js');
const { HapCameraStream } = require('./hapStream.js');

const COMMAND = { END: 1, START: 2 };
const VIDEO_CODEC = { 1: 'h264', 2: 'hevc' };
const SAMPLE_RATE = { 1: 16, 2: 24, 3: 32, 4: 48 }; // kHz
const CONTROL_STATUS = { 0: 'success', 1: 'unknown session', 2: 'no such stream', 3: 'busy', 4: 'error' };

// The tier closest to the size asked for, without going over it; the smallest when every tier is larger.
function chooseTier(tiers, width, height) {
  const fitting = tiers.filter((t) => t.width <= width && t.height <= height);
  const pool = fitting.length ? fitting : tiers;
  return pool.reduce((best, t) => (fitting.length ? t.width * t.height > best.width * best.height : t.width * t.height < best.width * best.height) ? t : best);
}

// Supported Video or Audio Stream Tiers: codec (1), payload type (2), then one tier per repeated entry 3.
function decodeTiers(value, readTier) {
  const entries = tlv.decodeList(Buffer.from(value, 'base64'));
  const field = (type) => (entries.find(([t]) => t === type) || [])[1];
  const tiers = entries.filter(([type]) => type === 3).map(([, entry]) => readTier(tlv.decode(entry)));
  return { codec: field(1) && field(1)[0], payloadType: field(2) && field(2)[0], tiers };
}

class TierCameraStream extends HapCameraStream {
  constructor(options) {
    super(options);
    this.videoSsrcOurs = crypto.randomBytes(4).readUInt32LE();
    this.audioSsrcOurs = (this.videoSsrcOurs + 1) >>> 0;
    this.encryptsWithOwnKey = true; // media under the key it answers Setup Endpoints with; our RTCP under ours
  }

  async _tiers() {
    if (!this.tiers) {
      const video = decodeTiers(await this._read(this.camera.videoTiers), (t) => ({
        id: t[1].readUInt32LE(), bitrate: t[3] && t[3].readUInt32LE(), width: t[4].readUInt16LE(), height: t[5].readUInt16LE(), fps: t[6] && t[6][0],
      }));
      const audio = decodeTiers(await this._read(this.camera.audioTiers), (t) => ({
        id: t[1].readUInt32LE(), sampleRate: t[3] && SAMPLE_RATE[t[3][0]],
      }));
      if (!video.tiers.length || !audio.tiers.length) {
        throw new CameraError('ENDPOINT_UNREACHABLE', 'the camera offers no stream tiers', `Supported Video Stream Tiers: ${video.tiers.length}, Supported Audio Stream Tiers: ${audio.tiers.length}`);
      }
      this.tiers = { video, audio };
      this.videoCodec = VIDEO_CODEC[video.codec] || 'unknown';
      this.videoPayloadType = video.payloadType;
      debug('tiers', this.camera.aid, this.videoCodec, JSON.stringify(video.tiers), JSON.stringify(audio.tiers));
    }
    return this.tiers;
  }

  /**
   * The audio the camera streams: one Opus tier.
   */
  async audioCodecs() {
    const { audio } = await this._tiers();
    return [{ codec: 'opus', sampleRates: audio.tiers.map((t) => t.sampleRate).filter(Boolean) }];
  }

  /**
   * Start the tier closest to the size asked for. Audio is the camera's single audio tier.
   */
  async start({ width = 1280, height = 720 } = {}) {
    const { video, audio } = await this._tiers();
    const tier = chooseTier(video.tiers, width, height);
    this.tier = tier;
    const status = await this._control(COMMAND.START,
      3, tlv.u32(tier.id), 4, tlv.u32(this.videoSsrcOurs), 5, tlv.u32(audio.tiers[0].id), 6, tlv.u32(this.audioSsrcOurs));
    if (status !== 0) {
      throw new CameraError(status === 3 ? 'ENDPOINT_BUSY' : 'ENDPOINT_UNREACHABLE', 'the camera didn\'t start the stream',
        `RTP Streaming Control answered status ${status} (${CONTROL_STATUS[status] || 'unknown'})`);
    }
    this.started = true;
    debug('started tier', this.camera.aid, JSON.stringify(tier));
  }

  // RTP Streaming Control answers in its write response.
  async _control(command, ...pairs) {
    const value = tlv.encode(1, this.sessionId, 2, command, ...pairs).toString('base64');
    const response = await this._request('PUT', '/characteristics', { characteristics: [{ aid: this.camera.aid, iid: this.camera.control, value, r: true }] });
    const answer = response && response.characteristics && response.characteristics[0];
    if (!answer || answer.value === undefined) {
      throw new CameraError('ENDPOINT_UNREACHABLE', 'the camera didn\'t answer the stream request', `RTP Streaming Control returned ${answer ? `HAP status ${answer.status}` : 'no answer'}`);
    }
    const status = tlv.decode(Buffer.from(answer.value, 'base64'))[2];
    return status ? status[0] : undefined;
  }

  async _command(command) {
    // Only End reaches here, from HapCameraStream.stop()
    await this._control(command === 0 ? COMMAND.END : command);
  }
}

module.exports = { TierCameraStream, chooseTier };
