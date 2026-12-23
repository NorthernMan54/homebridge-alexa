// The one place homebridge-alexa loads @homebridge/camera-utils (an ES module, loaded with require()): the camera
// streams and the WebRTC media bridge are shared with other Homebridge plugins. What is specific to Alexa lives here:
// the ICE servers and interface, the H.264 level an Echo decodes, and how a view that stalled or failed is reported.
//
//   camera --SRTP H.264--> UDP socket --decrypt--> werift track --DTLS-SRTP--> Alexa
//
// createBridge({ sessionId, stream, log, options }) returns a bridge with:
//   answer(offerSdp) -> Promise<string>  SDP answer with every ICE candidate (Alexa doesn't trickle).
//   connected()      -> Promise<void>    Alexa reports the WebRTC session is up (Alexa doesn't always send SessionConnected).
//   onConnectionState(listener)         The WebRTC connection's state: 'connected', 'failed', 'closed' and the others,
//                                       and 'stalled' when the camera's video stops, or Alexa can't decode it.
//   close()          -> Promise<void>    Release media resources. The session manager stops the HAP stream itself.
const debug = require('debug')('alexa:camera:bridge');
const { CameraError, HapCameraStream, TierCameraStream, WebRTCBridge, tlv } = require('@homebridge/camera-utils/webrtc');

const ALEXA_MAX_H264_LEVEL = 41; // Alexa decodes H.264 up to High profile level 4.1 (1080p)
const DECODE_TIMEOUT = 10000; // Alexa asking for keyframes nonstop this long: it can't decode what we pass through
const UNREACHABLE_HINT = 'Alexa couldn\'t reach this host over UDP: check that your router and firewall allow outbound UDP';

class AlexaBridge {
  constructor({ sessionId, stream, log = () => { }, options = {} }) {
    const name = `${stream.name || 'Camera'} camera:`;
    // Homebridge's logger methods must be called on the logger
    const error = (...args) => (log.error ? log.error(...args) : log(...args));
    const warn = (...args) => (log.warn ? log.warn(...args) : log(...args));
    this.sessionId = sessionId;
    this.log = log;
    this.name = name;
    this.bridge = new WebRTCBridge({
      sessionId,
      stream,
      // No STUN or TURN servers: Alexa's end is a public server that this host connects out to
      iceInterface: 'default-route', // so Docker bridges, VPNs and other virtual interfaces offer Alexa no candidates
      maxH264Level: ALEXA_MAX_H264_LEVEL,
      decodeTimeout: options.decodeTimeout || DECODE_TIMEOUT,
      preferSmallVideo: true,
      talkback: Boolean(options.talkback), // Alexa's microphone to the camera's speaker
      mediaTimeout: options.mediaTimeout,
      ffmpeg: options.ffmpeg,
      debug: (message) => debug(sessionId, message),
      warn: (message) => warn(name, message),
      info: (message) => log(name, message),
      // Two lines naming the camera: what happened, then our interpretation.
      onStall: (what, why) => {
        error(name, what);
        error(name, why);
      },
    });
    this.bridge.onConnectionState((state) => {
      if (state === 'connected') {
        this.connectedAt = this.connectedAt || Date.now();
      } else if (state === 'failed') {
        error(name, this.connectedAt ? 'the connection to Alexa failed mid-view' : 'Alexa couldn\'t connect to this host');
        error(name, UNREACHABLE_HINT);
      }
    });
  }

  answer(offerSdp) {
    return this.bridge.answer(offerSdp);
  }

  onConnectionState(listener) {
    this.bridge.onConnectionState(listener);
  }

  get stats() {
    return this.bridge.stats;
  }

  async connected() {
    debug('connected', this.sessionId, this.stats);
  }

  async close() {
    if (this.connectedAt && !this.closed) { // one line per view that played, so partial loss shows without debug
      const { videoPackets, packetsLost, nacked, keyframes, viewerKeyframeRequests, talkbackPackets } = this.stats;
      this.log(this.name, `live view ended after ${Math.round((Date.now() - this.connectedAt) / 1000)} s (${videoPackets} video packets, ${packetsLost} lost from the camera, ${nacked} missed by Alexa, ${keyframes} keyframes, ${viewerKeyframeRequests} keyframe requests${talkbackPackets ? `, ${talkbackPackets} talkback packets` : ''})`);
    }
    this.closed = true;
    await this.bridge.close();
  }
}

function createBridge(context) {
  return new AlexaBridge(context);
}

// The stream for a camera cookie: the iOS 27 form (Multi-Tier RTP Stream Management), or the classic one.
function createStream({ host, port, pin, camera }) {
  const Stream = camera.form === 'tiers' ? TierCameraStream : HapCameraStream;
  return new Stream({ host, port, pin, camera, name: camera.name });
}

module.exports = { createBridge, createStream, CameraError, tlv, UNREACHABLE_HINT, ALEXA_MAX_H264_LEVEL };
