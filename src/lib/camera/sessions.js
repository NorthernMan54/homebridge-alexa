// Tracks Alexa RTC sessions: each one pairs a HAP camera stream with a media bridge.
const debug = require('debug')('alexa:camera:session');
const { CameraError } = require('./errors.js');

const ANSWER_TIMEOUT = 5000; // Alexa needs the SDP answer within 6 seconds of the offer
const CONNECT_TIMEOUT = 30000; // An answered session whose WebRTC connection never comes up is torn down
const DISCONNECT_GRACE = 15000; // A WebRTC connection that stays disconnected this long is gone (Echo Show lost its network)
const MAX_SESSIONS = 4;

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new CameraError('ENDPOINT_UNREACHABLE', message, `no SDP answer within ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

class CameraSessions {
  /**
   * @param {object} options
   * @param {function(object): Promise<object>} options.createStream - camera cookie -> HapCameraStream
   * @param {function(object): object} options.createBridge - { sessionId, stream, log } -> bridge
   * @param {function} [options.log]
   */
  constructor({ createStream, createBridge, log = () => { }, answerTimeout = ANSWER_TIMEOUT, connectTimeout = CONNECT_TIMEOUT, disconnectGrace = DISCONNECT_GRACE, maxSessions = MAX_SESSIONS }) {
    this.createStream = createStream;
    this.createBridge = createBridge;
    this.log = log;
    this.answerTimeout = answerTimeout;
    this.connectTimeout = connectTimeout;
    this.disconnectGrace = disconnectGrace;
    this.maxSessions = maxSessions;
    this.sessions = new Map();
  }

  /**
   * Handle InitiateSessionWithOffer.
   * @returns {Promise<string>} the SDP answer
   */
  async initiate({ sessionId, endpointId, camera, offer }) {
    if (!sessionId || !offer) {
      throw new CameraError('INVALID_DIRECTIVE', 'Missing sessionId or offer');
    }
    if (this.sessions.has(sessionId)) {
      await this.end(sessionId);
    }
    if (this.sessions.size >= this.maxSessions) {
      throw new CameraError('ENDPOINT_BUSY', `Too many camera sessions (${this.maxSessions})`);
    }
    const session = { sessionId, endpointId, started: Date.now() };
    this.sessions.set(sessionId, session);
    try {
      const answer = await withTimeout((async () => {
        const stream = await this.createStream(camera);
        if (session.ended) {
          await stream.stop();
          throw new CameraError('ENDPOINT_UNREACHABLE', 'Camera session ended');
        }
        session.stream = stream;
        session.bridge = this.createBridge({ sessionId, stream, log: this.log });
        // Alexa doesn't send SessionConnected, so the WebRTC connection itself says when a session is up, and when it is gone.
        if (session.bridge.onConnectionState) {
          session.bridge.onConnectionState((state) => {
            clearTimeout(session.timer);
            if (state === 'connected') {
              session.connected = true;
            } else if (state === 'failed' || state === 'closed' || state === 'stalled') {
              this.end(sessionId);
            } else if (state === 'disconnected') {
              // ICE may recover; if not, nothing else ends the session, since Alexa can't send SessionDisconnected either.
              session.timer = setTimeout(() => {
                this._report(camera, `the connection to Alexa dropped and didn't recover within ${Math.round(this.disconnectGrace / 1000)} s`,
                  'the network between this host and Alexa, or the Echo went offline');
                this.end(sessionId);
              }, this.disconnectGrace);
              session.timer.unref();
            }
          });
        }
        return session.bridge.answer(offer);
      })(), this.answerTimeout, 'the camera took too long to start');
      if (session.ended) {
        throw new CameraError('ENDPOINT_UNREACHABLE', 'Camera session ended');
      }
      if (!session.connected) {
        session.timer = setTimeout(() => {
          this._report(camera, `Alexa didn't connect within ${Math.round(this.connectTimeout / 1000)} s`,
            'Alexa couldn\'t reach this host over UDP: check your router allows outbound UDP, or add a TURN server (cameraIceServers)');
          this.end(sessionId);
        }, this.connectTimeout);
        session.timer.unref();
      }
      debug('answered', sessionId, Date.now() - session.started, 'ms');
      return answer;
    } catch (err) {
      await this.end(sessionId);
      throw err;
    }
  }

  // Two lines naming the camera: what happened, then our interpretation.
  _report(camera, what, why) {
    const name = `${(camera && camera.name) || 'Camera'} camera:`;
    const error = (...args) => (this.log.error ? this.log.error(...args) : this.log(...args)); // Homebridge's logger needs its this
    error(name, what);
    error(name, why);
  }

  /**
   * Handle SessionConnected.
   */
  async connected(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new CameraError('INVALID_VALUE', 'Unknown camera session');
    }
    clearTimeout(session.timer);
    await session.bridge.connected();
    debug('connected', sessionId);
  }

  /**
   * Handle SessionDisconnected, and every other way a session ends. Never throws.
   */
  async end(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    this.sessions.delete(sessionId);
    session.ended = true;
    clearTimeout(session.timer);
    for (const part of [session.bridge && (() => session.bridge.close()), session.stream && (() => session.stream.stop())]) {
      if (part) {
        try {
          await part();
        } catch (err) {
          debug('error ending session', sessionId, err.message);
        }
      }
    }
    debug('ended', sessionId);
  }

  async endAll() {
    await Promise.all([...this.sessions.keys()].map((id) => this.end(id)));
  }
}

module.exports = { CameraSessions };
