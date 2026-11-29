/* global Buffer */
// Starts and stops a HomeKit camera's RTP stream, acting as the HAP controller.
//
// Every request for one stream goes over a single persistent HTTP connection: HAP-NodeJS ties a stream
// session to the connection that set it up, so this can't use hap-node-client's one-request-per-connection
// HAPcontrol. (HAP-NodeJS 2.4 beta goes further and answers Setup Endpoints only to paired connections,
// which insecure mode never is; see docs/Cameras.md.)
const http = require('http');
const crypto = require('crypto');
const debug = require('debug')('alexa:camera:hap');
const tlv = require('./tlv.js');
const { CameraError } = require('./errors.js');

const REQUEST_TIMEOUT = 5000;
const HAP_STATUS = {
  '-70401': 'insufficient privileges', '-70402': 'service communication failure', '-70403': 'resource busy',
  '-70404': 'read only', '-70405': 'write only', '-70406': 'notification not supported', '-70407': 'out of resources',
  '-70408': 'operation timed out', '-70409': 'resource does not exist', '-70410': 'invalid value', '-70411': 'insufficient authorization',
};
const SETUP_STATUS = { 0: 'success', 1: 'busy', 2: 'error' };
const REFUSED = 'the camera\'s Homebridge refused the request: it isn\'t running in insecure mode (-I), or its PIN doesn\'t match';

// A HAP status from a characteristic read or write, raw as HAP-NodeJS sent it. HAP refuses an unpaired request with
// -70401 when insecure mode is off, or the PIN is wrong.
function hapStatusError(status, characteristic) {
  const raw = `HAP status ${status} (${HAP_STATUS[status] || 'unknown'}) on ${characteristic}`;
  return Number(status) === -70401 ? new CameraError('ENDPOINT_UNREACHABLE', REFUSED, raw) : new Error(raw);
}
const SRTP_AES_CM_128_HMAC_SHA1_80 = 0;
const COMMAND = { END: 0, START: 1 };
const AUDIO_CODEC = { 2: 'aac-eld', 3: 'opus' };
const AUDIO_CODEC_TYPE = { 'aac-eld': 2, 'opus': 3 };
const SAMPLE_RATE = { 0: 8, 1: 16, 2: 24 }; // kHz
const SAMPLE_RATE_TYPE = { 8: 0, 16: 1, 24: 2 };

class HapCameraStream {
  /**
   * @param {object} options
   * @param {string} options.host - homebridge instance address
   * @param {number} options.port - homebridge instance HAP port
   * @param {string} options.pin - homebridge PIN, sent as the authorization header in insecure mode
   * @param {object} options.camera - iids from the endpoint's Camera cookie: aid, setup, selected, active
   */
  constructor({ host, port, pin, camera }) {
    this.host = host;
    this.port = port;
    this.pin = pin;
    this.camera = camera;
    this.agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    this.sessionId = crypto.randomBytes(16);
    this.started = false;
  }

  _request(method, path, body) {
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: this.host,
        port: this.port,
        method,
        path,
        agent: this.agent,
        timeout: REQUEST_TIMEOUT,
        headers: { 'Content-Type': 'Application/json', authorization: this.pin },
      }, (res) => {
        let data = '';
        res.on('data', (chunk) => data += chunk);
        res.on('end', () => {
          if (res.statusCode === 401 || res.statusCode === 470) {
            reject(new CameraError('ENDPOINT_UNREACHABLE', REFUSED, `HAP ${method} ${path} returned HTTP ${res.statusCode}`));
          } else if (res.statusCode >= 300 && res.statusCode !== 207) {
            reject(new Error(`HAP ${method} ${path} returned HTTP ${res.statusCode}`));
          } else {
            try {
              resolve(data ? JSON.parse(data) : null);
            } catch (err) {
              reject(err);
            }
          }
        });
      });
      req.on('timeout', () => req.destroy(new Error(`HAP ${method} ${path} timed out`)));
      req.on('error', reject);
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  }

  async _write(iid, value) {
    const response = await this._request('PUT', '/characteristics', { characteristics: [{ aid: this.camera.aid, iid, value }] });
    const failed = response && response.characteristics && response.characteristics.find((c) => c.status);
    if (failed) {
      throw hapStatusError(failed.status, `${this.camera.aid}.${iid}`);
    }
  }

  async _read(iid) {
    const response = await this._request('GET', `/characteristics?id=${this.camera.aid}.${iid}`);
    const characteristic = response.characteristics[0];
    if (characteristic.status) {
      throw hapStatusError(characteristic.status, `${this.camera.aid}.${iid}`);
    }
    return characteristic.value;
  }

  /**
   * The audio codecs the camera offers, from Supported Audio Stream Configuration.
   * @returns {Promise<Array<{codec: string, sampleRates: number[]}>>} codec is 'opus' or 'aac-eld'; empty if unknown
   */
  async audioCodecs() {
    if (!this.camera.audio) {
      return [];
    }
    const config = Buffer.from(await this._read(this.camera.audio), 'base64');
    const codecs = [];
    for (const [type, value] of tlv.decodeList(config)) {
      if (type !== 1) continue;
      const entry = tlv.decode(value);
      const codec = entry[1] && AUDIO_CODEC[entry[1][0]];
      if (!codec) continue;
      const sampleRates = [];
      for (const [paramType, param] of tlv.decodeList(entry[2] || Buffer.alloc(0))) {
        if (paramType === 3 && SAMPLE_RATE[param[0]]) sampleRates.push(SAMPLE_RATE[param[0]]);
      }
      const existing = codecs.find((c) => c.codec === codec);
      if (existing) {
        existing.sampleRates = [...new Set(existing.sampleRates.concat(sampleRates))];
      } else {
        codecs.push({ codec, sampleRates });
      }
    }
    debug('audio codecs', this.camera.aid, JSON.stringify(codecs));
    return codecs;
  }

  /**
   * Tell the camera where to send its stream and with which SRTP key.
   * @param {object} target
   * @param {string} target.address - IPv4 address the camera sends to
   * @param {number} target.videoPort
   * @param {number} target.audioPort
   * @param {Buffer} target.srtpKey - 16 bytes
   * @param {Buffer} target.srtpSalt - 14 bytes
   * @returns {Promise<object>} the camera's address, video port, SSRC and the SRTP key and salt it sends with
   */
  async setup({ address, videoPort, audioPort, srtpKey, srtpSalt }) {
    // Active can't be written without admin rights, which an insecure connection doesn't have.
    // It's off only when the user turned the camera's streaming off in the Home app.
    if (this.camera.active && Number(await this._read(this.camera.active)) === 0) {
      throw new CameraError('ENDPOINT_UNREACHABLE', 'streaming is turned off for this camera in the Home app', `Active = 0 on ${this.camera.aid}.${this.camera.active}`);
    }
    const srtp = tlv.encode(1, SRTP_AES_CM_128_HMAC_SHA1_80, 2, srtpKey, 3, srtpSalt);
    const request = tlv.encode(
      1, this.sessionId,
      3, tlv.encode(1, 0, 2, address, 3, tlv.u16(videoPort), 4, tlv.u16(audioPort)),
      4, srtp,
      5, srtp);
    await this._write(this.camera.setup, request.toString('base64'));
    const answer = tlv.decode(Buffer.from(await this._read(this.camera.setup), 'base64'));
    const status = answer[2] ? answer[2][0] : undefined;
    if (status !== 0) {
      const raw = `Setup Endpoints answered status ${status === undefined ? 'missing' : `${status} (${SETUP_STATUS[status] || 'unknown'})`}`;
      throw status === 1
        ? new CameraError('ENDPOINT_BUSY', 'the camera is already streaming to as many viewers as it can', raw)
        : new CameraError('ENDPOINT_UNREACHABLE', 'the camera\'s Homebridge didn\'t set up a stream', raw);
    }
    if (!answer[1] || !answer[1].equals(this.sessionId)) {
      throw new CameraError('ENDPOINT_UNREACHABLE', 'the camera answered another controller\'s stream setup',
        `Setup Endpoints answered for session ${answer[1] ? answer[1].toString('hex') : 'missing'}, expected ${this.sessionId.toString('hex')}`);
    }
    const accessory = tlv.decode(answer[3]);
    const video = tlv.decode(answer[4]);
    const audio = answer[5] ? tlv.decode(answer[5]) : video;
    this.ssrc = answer[6].readUInt32LE();
    this.audioSsrc = answer[7] ? answer[7].readUInt32LE() : this.ssrc + 1;
    const result = {
      address: accessory[2].toString(),
      videoPort: accessory[3].readUInt16LE(),
      audioPort: accessory[4] ? accessory[4].readUInt16LE() : accessory[3].readUInt16LE(),
      ssrc: this.ssrc,
      audioSsrc: this.audioSsrc,
      srtpKey: video[2],
      srtpSalt: video[3],
      audioSrtpKey: audio[2],
      audioSrtpSalt: audio[3],
    };
    debug('setup', this.host, this.camera.aid, result.address, result.videoPort, result.ssrc);
    return result;
  }

  /**
   * Start H.264 video, with audio in the codec and sample rate given (a codec the camera offers).
   * @param {object} video
   */
  async start({ width = 1280, height = 720, fps = 30, bitrate = 1500, mtu = 1378, payloadType = 99, profile = 0, level = 0,
    audio = { codec: 'opus', sampleRate: 16, payloadType: 110, bitrate: 24 } } = {}) {
    const videoParameters = tlv.encode(
      1, 0, // H.264
      2, tlv.encode(1, profile, 2, level, 3, 0), // profile, level, non-interleaved packetization
      3, tlv.encode(1, tlv.u16(width), 2, tlv.u16(height), 3, fps),
      4, tlv.encode(1, payloadType, 2, tlv.u32(this.ssrc), 3, tlv.u16(bitrate), 4, tlv.f32(0.5), 5, tlv.u16(mtu)));
    const audioParameters = tlv.encode(
      1, AUDIO_CODEC_TYPE[audio.codec],
      2, tlv.encode(1, 1, 2, 0, 3, SAMPLE_RATE_TYPE[audio.sampleRate], 4, 20), // mono, variable bitrate, sample rate, 20 ms
      3, tlv.encode(1, audio.payloadType || 110, 2, tlv.u32(this.audioSsrc), 3, tlv.u16(audio.bitrate || 24), 4, tlv.f32(5), 6, 13),
      4, 0);
    await this._command(COMMAND.START, videoParameters, audioParameters);
    this.started = true;
  }

  async _command(command, videoParameters, audioParameters) {
    const pairs = [1, tlv.encode(1, this.sessionId, 2, command)];
    if (videoParameters) pairs.push(2, videoParameters);
    if (audioParameters) pairs.push(3, audioParameters);
    await this._write(this.camera.selected, tlv.encode(...pairs).toString('base64'));
  }

  /**
   * End the stream, if started, and close the connection.
   */
  async stop() {
    try {
      if (this.started) {
        this.started = false;
        await this._command(COMMAND.END);
      }
    } finally {
      this.agent.destroy();
    }
  }
}

module.exports = { HapCameraStream };
