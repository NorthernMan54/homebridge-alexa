// The media bridge turns a camera's SRTP stream into the WebRTC session Alexa offered.
//
//   camera --SRTP H.264--> UDP socket --decrypt--> werift track --DTLS-SRTP--> Alexa
//
// createBridge({ sessionId, stream, log, options }) returns:
//   answer(offerSdp) -> Promise<string>  SDP answer with every ICE candidate (Alexa doesn't trickle).
//   connected()      -> Promise<void>    Alexa reports the WebRTC session is up (Alexa doesn't always send SessionConnected).
//   onConnectionState(listener)         The WebRTC connection's state: 'connected', 'failed', 'closed' and the others,
//                                       and 'stalled' when the camera's video stops, or Alexa can't decode it.
//   close()          -> Promise<void>    Release media resources. The session manager stops the HAP stream itself.
//
// H.264 from a classic camera passes through untouched. HEVC from an iOS 27 camera is converted to H.264 with ffmpeg. Opus audio passes through too when the camera offers it.
// AAC-ELD audio is converted to Opus with Homebridge's ffmpeg; without a usable ffmpeg such a camera streams
// video alone, its audio m-line answered inactive.
const crypto = require('crypto');
const debug = require('debug')('alexa:camera:bridge');
const { CameraError } = require('./errors.js');
const { AacEldToOpus, HevcToH264 } = require('./transcoder.js');
const { H264ParamSetFixer } = require('./h264ParamSets.js');
const { bindSocket, localAddressFor, growReceiveBuffer, receiveBufferDrops } = require('./udp.js');

const GATHER_TIMEOUT = 2500; // ICE gathering budget inside Alexa's 6 second answer deadline
const CANDIDATE_GRACE = 100; // other interfaces' candidates of the same type arrive within a few ms
const RTCP_INTERVAL = 1000; // HAP cameras end a stream they get no RTCP for
const ALEXA_MAX_H264_LEVEL = 41; // Alexa decodes H.264 up to High profile level 4.1 (1080p)
const MEDIA_TIMEOUT = 10000; // video stopped this long: the camera, its Homebridge or the network has gone
const DECODE_TIMEOUT = 10000; // Alexa asking for keyframes nonstop this long: it can't decode what we pass through
const BUFFER_EVIDENCE = 3000; // sooner when this host's receive buffers are visibly dropping the camera's video
const PLI_GAP = 1500; // a pause this long between Alexa's keyframe requests: it decoded something
const SMALL_BUFFER = 1024 * 1024; // below this, a camera's keyframe burst can overflow the camera socket
const UNREACHABLE_HINT = 'Alexa couldn\'t reach this host over UDP: check your router allows outbound UDP, or add a TURN server (cameraIceServers)';
const DEFAULT_ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
const DEFAULT_ROUTE_PROBE = '8.8.8.8'; // only routed, never sent to: finds the interface toward the internet
const DEFAULT_VIDEO = { width: 1280, height: 720, fps: 30, bitrate: 1500, mtu: 1200 };

let warnedSmallBuffer = false;

let werift;
function loadWerift() {
  if (!werift) {
    werift = require('werift');
  }
  return werift;
}

class WebRTCBridge {
  constructor({ sessionId, stream, log = () => { }, options = {} }) {
    this.sessionId = sessionId;
    this.stream = stream;
    this.log = log;
    // An empty list from the config UI means "not set". hostOnly (tests, a LAN-only setup) uses no servers at all.
    this.iceServers = options.hostOnly ? [] : (options.iceServers && options.iceServers.length ? options.iceServers : DEFAULT_ICE_SERVERS);
    this.video = Object.assign({}, DEFAULT_VIDEO, options.video);
    this.mediaTimeout = options.mediaTimeout || MEDIA_TIMEOUT;
    this.decodeTimeout = options.decodeTimeout || DECODE_TIMEOUT;
    this.stats = { packets: 0, bytes: 0, lost: 0, dropped: 0, keyframes: 0, audioPackets: 0, plis: 0, nacked: 0 };
    this.stateListeners = [];
    this.closed = false;
  }

  // A session can end while its answer is still being built: Alexa disconnects, or the answer times out.
  // Every step after an await checks, so nothing is started for a session that is gone.
  _checkOpen() {
    if (this.closed) {
      throw new CameraError('ENDPOINT_UNREACHABLE', 'Camera session ended');
    }
  }

  // address: the interface the default route leaves by. ICE binds to it, so Docker bridges, VPNs and other virtual
  // interfaces offer Alexa no candidates (a Docker bridge gains a server-reflexive one through Docker's NAT).
  _createPeer(address) {
    const { RTCPeerConnection, RTCRtpCodecParameters, MediaStreamTrack } = loadWerift();
    this.pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceInterfaceAddresses: address ? { udp4: address } : undefined,
      iceUseDefaultStunServer: false,
      // werift's setLocalDescription waits for STUN (5 s by default) and TURN TCP/TLS (8 s): both must fit Alexa's answer deadline
      iceStunGatherTimeout: 2,
      iceTurnConnectTimeout: 2,
      iceUseIpv6: false, // Alexa takes IPv4 candidates only
      iceUseLinkLocalAddress: false,
      bundlePolicy: 'max-bundle',
      codecs: {
        video: [new RTCRtpCodecParameters({
          mimeType: 'video/H264',
          clockRate: 90000,
          rtcpFeedback: [{ type: 'nack' }, { type: 'nack', parameter: 'pli' }, { type: 'ccm', parameter: 'fir' }, { type: 'goog-remb' }],
          parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
        })],
        audio: [new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2 })],
      },
    });
    this.track = new MediaStreamTrack({ kind: 'video' });
    this.audioTrack = new MediaStreamTrack({ kind: 'audio' });
    // Alexa doesn't trickle, so the answer waits for the candidate that matters most: a relay when a TURN
    // server is configured, else a server-reflexive one when a STUN server is, else only host candidates.
    const urls = this.iceServers.flatMap((server) => [].concat(server.urls));
    this.wantedCandidate = urls.some((url) => /^turns?:/.test(url)) ? 'relay' : urls.some((url) => /^stun:/.test(url)) ? 'srflx' : undefined;
    this.candidateArrived = new Promise((resolve) => {
      this.pc.onIceCandidate.subscribe((candidate) => {
        if (candidate && this.wantedCandidate && candidate.candidate.includes(` typ ${this.wantedCandidate}`)) {
          resolve();
        }
      });
    });
    this.pc.connectionStateChange.subscribe((state) => {
      debug('connection', this.sessionId, state);
      if (state === 'connected') {
        this.connectedAt = this.connectedAt || Date.now();
        this._logRoute();
      }
      if (state === 'failed') {
        this._report(this.connectedAt ? 'the connection to Alexa failed mid-view' : 'Alexa couldn\'t connect to this host',
          UNREACHABLE_HINT);
      }
      this.stateListeners.forEach((listener) => listener(state));
    });
  }

  // The candidate pair ICE chose: which of our addresses Alexa's media goes from, and to where.
  _logRoute() {
    const pair = this.pc.iceTransports.map((t) => t.getSelectedCandidatePair()).find(Boolean);
    const describe = (c) => `${c.type} ${c.address}:${c.port}`;
    debug('route', this.sessionId, pair ? `${describe(pair.local)} -> ${describe(pair.remote)}` : 'none selected');
  }

  async _waitForCandidates() {
    if (this.pc.iceGatheringState === 'complete' || !this.wantedCandidate) {
      return;
    }
    let timer;
    await Promise.race([
      this.candidateArrived.then(() => new Promise((resolve) => setTimeout(resolve, CANDIDATE_GRACE))),
      new Promise((resolve) => this.pc.iceGatheringStateChange.subscribe((state) => state === 'complete' && resolve())),
      new Promise((resolve) => { timer = setTimeout(resolve, GATHER_TIMEOUT); }),
    ]);
    clearTimeout(timer);
  }

  async answer(offerSdp) {
    const started = Date.now();
    const address = await localAddressFor(DEFAULT_ROUTE_PROBE).catch((err) => {
      debug('no default route, gathering on every interface', this.sessionId, err.message);
    });
    this._checkOpen();
    this._createPeer(address);
    await this.pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
    this._checkOpen();
    const transceivers = this.pc.getTransceivers();
    const video = transceivers.find((t) => t.kind === 'video');
    if (!video) {
      throw new CameraError('INVALID_DIRECTIVE', 'Offer has no video');
    }
    video.setDirection('sendonly');
    await video.sender.replaceTrack(this.track);

    // HAP needs an audio codec the camera offers in every START; only Opus can go on to Alexa untouched.
    const codecs = await this.stream.audioCodecs().catch((err) => {
      debug('audio codecs unreadable', this.sessionId, err.message);
      return [];
    });
    this._checkOpen();
    const opus = codecs.find((c) => c.codec === 'opus');
    const chosen = opus || codecs[0] || { codec: 'opus', sampleRates: [] };
    this.audio = { codec: chosen.codec, sampleRate: Math.max(...chosen.sampleRates.filter((r) => r <= 24), 0) || 16 };
    const audio = transceivers.find((t) => t.kind === 'audio');
    const aacEld = codecs.find((c) => c.codec === 'aac-eld');
    this.transcodeAudio = Boolean(audio && !opus && aacEld && AacEldToOpus.available());
    if (this.audio.codec === 'aac-eld') {
      this.audio.sampleRate = 16; // the one AAC-ELD config HAP cameras share; see transcoder.js
    }
    this.forwardAudio = Boolean(audio && (opus || this.transcodeAudio));
    if (this.forwardAudio) {
      audio.setDirection('sendonly');
      await audio.sender.replaceTrack(this.audioTrack);
    } else {
      transceivers.filter((t) => t.kind === 'audio').forEach((t) => t.setDirection('inactive'));
      if (codecs.length && !opus) {
        debug('camera audio can\'t be converted without ffmpeg, streaming video only', this.sessionId, codecs.map((c) => c.codec).join(','));
      }
    }
    video.sender.onGenericNack.subscribe((nack) => {
      this.stats.nacked += nack.lost.length; // packets Alexa missed: loss on the path to Alexa
    });
    video.sender.onPictureLossIndication.subscribe(() => {
      const now = Date.now();
      // An Echo that can't decode asks several times a second: log the first, then a count each second
      if (!this.pliLoggedAt || now - this.pliLoggedAt >= 1000) {
        debug('PLI from Alexa', this.sessionId, this.stats.plis + 1, 'so far');
        this.pliLoggedAt = now;
      }
      if (!this.pliRunStart || now - this.lastPli > PLI_GAP) {
        this.pliRunStart = now;
      }
      this.lastPli = now;
      this.stats.plis++;
      if (this.videoTranscoder) {
        this._requestKeyframe();
      }
    });

    // Start the camera while ICE gathers, so video is flowing when Alexa connects.
    const [, answer] = await Promise.all([this._startCamera(), this.pc.createAnswer()]);
    await this.pc.setLocalDescription(answer);
    await this._waitForCandidates();
    this._checkOpen();
    const sdp = this.pc.localDescription.sdp;
    debug('answer ready', this.sessionId, Date.now() - started, 'ms', (sdp.match(/a=candidate/g) || []).length, 'candidates');
    return sdp;
  }

  async _startCamera() {
    const { SrtpSession, SrtcpSession, RtpPacket, isRtcp } = loadWerift();
    const address = await localAddressFor(this.stream.host);
    this._checkOpen();
    const socket = await bindSocket(address);
    if (this.closed) {
      socket.close();
      this._checkOpen();
    }
    this.socket = socket;
    this.receiveBuffer = growReceiveBuffer(socket);
    this.dropsAtStart = receiveBufferDrops();
    debug('camera socket receive buffer', this.sessionId, this.receiveBuffer);
    if (this.receiveBuffer < SMALL_BUFFER && !warnedSmallBuffer) {
      warnedSmallBuffer = true;
      const warn = (...args) => (this.log.warn ? this.log.warn(...args) : this.log(...args));
      warn(`Cameras: this host limits the UDP receive buffer for camera video to ${Math.round(this.receiveBuffer / 1024)} KB, so a camera that sends`,
        'large keyframes, or runs on this host, may not show on Alexa. Raise net.core.rmem_max (see Troubleshooting).');
    }
    const port = this.socket.address().port;
    const key = crypto.randomBytes(16);
    const salt = crypto.randomBytes(14);
    let audioPort = port;
    if (this.transcodeAudio) {
      this.transcoder = new AacEldToOpus({ log: this.log });
      audioPort = await this.transcoder.prepare(address);
      this._checkOpen();
    }
    const camera = await this.stream.setup({ address, videoPort: port, audioPort, srtpKey: key, srtpSalt: salt });
    this._checkOpen();
    this.camera = camera;
    if (this.stream.videoCodec === 'hevc') {
      if (!HevcToH264.available()) {
        throw new CameraError('ENDPOINT_UNREACHABLE', 'this camera streams HEVC, which needs ffmpeg to convert for Alexa', 'no ffmpeg with libx264 found');
      }
      this.videoTranscoder = new HevcToH264({ log: this.log });
      const { smallTier } = await this.videoTranscoder.prepare();
      this._checkOpen();
      if (smallTier) {
        this.video = Object.assign({}, this.video, { width: 640, height: 360, bitrate: Math.min(this.video.bitrate, 600) });
      }
      this.videoTranscoder.start({ payloadType: this.stream.videoPayloadType, bitrate: this.video.bitrate, fps: this.video.fps, onRtp: (packet) => this.track.writeRtp(packet) });
    }

    // A classic camera encrypts with the key we sent, and takes our RTCP under the key it answered with; an iOS 27
    // camera is the other way round. Video and audio each get their own SRTP context.
    const ours = { key, salt };
    const keysFor = (theirKey, theirSalt) => this.stream.encryptsWithOwnKey
      ? { localMasterKey: ours.key, localMasterSalt: ours.salt, remoteMasterKey: theirKey, remoteMasterSalt: theirSalt }
      : { localMasterKey: theirKey, localMasterSalt: theirSalt, remoteMasterKey: ours.key, remoteMasterSalt: ours.salt };
    const keys = keysFor(camera.srtpKey, camera.srtpSalt);
    const audioKeys = keysFor(camera.audioSrtpKey, camera.audioSrtpSalt);
    this.srtp = new SrtpSession({ keys, profile: 1 });
    this.srtcp = new SrtcpSession({ keys, profile: 1 });
    this.audioSrtp = new SrtpSession({ keys: audioKeys, profile: 1 });
    this.audioSrtcp = new SrtcpSession({ keys: audioKeys, profile: 1 });
    this.socket.on('message', (msg, from) => {
      if (!this.cameraSource) { // our RTCP goes to the port the camera answered; a camera sending from another may not hear it
        this.cameraSource = `${from.address}:${from.port}`;
        debug('camera media from', this.sessionId, this.cameraSource, 'RTCP to', `${camera.address}:${camera.videoPort}`);
      }
      try {
        if (isRtcp(msg)) {
          return; // Camera sender reports aren't needed: werift writes its own toward Alexa
        }
        if (msg.length >= 12 && msg.readUInt32BE(8) === camera.audioSsrc) {
          if (this.forwardAudio && !this.transcodeAudio) {
            const audioPacket = RtpPacket.deSerialize(this.audioSrtp.decrypt(msg));
            this.stats.audioPackets++;
            this.stats.lastAudioSequence = audioPacket.header.sequenceNumber;
            this.audioTrack.writeRtp(audioPacket);
          }
          return;
        }
        const plain = this.srtp.decrypt(msg);
        this.lastVideoAt = Date.now();
        this.stats.packets++;
        this.stats.bytes += msg.length;
        // Sequence gaps: video lost between the camera and us (a full receive buffer, the network)
        const sequence = plain.readUInt16BE(2);
        const step = this.stats.lastSequence === undefined ? 1 : (sequence - this.stats.lastSequence) & 0xffff;
        if (step > 0 && step < 0x8000) { // ignore late, reordered packets
          this.stats.lost += step - 1;
          this.stats.lastSequence = sequence;
        }
        if (this.videoTranscoder) {
          if (this.videoTranscoder.process) { // still starting: the converter needs the next keyframe anyway
            this.videoTranscoder.write(plain);
          }
          return;
        }
        const packet = RtpPacket.deSerialize(plain);
        if (isKeyframe(packet.payload)) {
          this.stats.keyframes++;
        }
        // A classic camera's H.264 passes through, unless its stream is beyond what Alexa decodes: UniFi Protect, for one,
        // may serve 2560x1440 (level 5.x) whatever size was asked. Its first SPS says.
        if (!this.videoChecked) {
          const info = h264StreamInfo(packet.payload);
          if (info) {
            this.videoChecked = true;
            this.stats.h264 = info;
            if (info.level > ALEXA_MAX_H264_LEVEL) {
              this._convertOversized(info, packet.header.payloadType);
              return;
            }
          }
        }
        // SPS/PPS sent apart from the keyframe, with another timestamp, leave Apple's decoder (the Alexa app) black
        this.paramSets = this.paramSets || new H264ParamSetFixer();
        for (const out of this.paramSets.process(packet)) {
          this.track.writeRtp(out);
        }
        if (this.paramSets.stats.inserted === 1 && !this.paramSetsLogged) {
          this.paramSetsLogged = true;
          debug('regrouping SPS/PPS with keyframes', this.sessionId);
        }
      } catch (err) {
        this.stats.dropped++;
        if (this.stats.dropped === 1) {
          debug('dropping camera packets', this.sessionId, err.message);
        }
      }
    });
    this.socket.on('error', (err) => debug('camera socket error', this.sessionId, err.message));

    if (this.transcodeAudio) {
      this.transcoder.start({
        cameraAddress: camera.address, srtpKey: key, srtpSalt: salt, payloadType: 110,
        onRtp: (packet) => {
          this.stats.audioPackets++;
          this.audioTrack.writeRtp(packet);
        },
      });
    }
    // Each RTCP stream gets its own sender SSRC: two SRTCP contexts sharing one would repeat packet
    // indexes, which a camera decrypting both with one context drops as replays. An iOS 27 camera matches
    // our RTCP to the SSRCs we gave it in Start.
    this.rtcpSsrc = this.stream.videoSsrcOurs !== undefined ? this.stream.videoSsrcOurs : crypto.randomBytes(4).readUInt32BE();
    this.audioRtcpSsrc = this.stream.audioSsrcOurs !== undefined ? this.stream.audioSsrcOurs : (this.rtcpSsrc + 1) >>> 0;
    await this.stream.start(Object.assign({}, this.video, { audio: this.audio }));
    this._checkOpen();
    this.rtcpTimer = setInterval(() => this._sendReceiverReport(), RTCP_INTERVAL);
    this.rtcpTimer.unref();
    this.lastVideoAt = Date.now();
    this.watchdog = setInterval(() => this._checkVideo(), Math.min(1000, this.mediaTimeout / 2));
    this.watchdog.unref();
    if (this.videoTranscoder) {
      this._requestKeyframe(); // the converter can't decode until the camera's next keyframe
    }
  }

  _sendReceiverReport() {
    if (!this.socket) {
      return;
    }
    const { RtcpRrPacket, RtcpReceiverInfo } = loadWerift();
    const report = (ssrc, highestSequence, sender = this.rtcpSsrc) => new RtcpRrPacket({
      ssrc: sender,
      reports: [new RtcpReceiverInfo({ ssrc, fractionLost: 0, packetsLost: 0, highestSequence: highestSequence || 0, jitter: 0, lsr: 0, dlsr: 0 })],
    }).serialize();
    this.socket.send(this.srtcp.encrypt(report(this.camera.ssrc, this.stats.lastSequence)), this.camera.videoPort, this.camera.address);
    if (this.stats.audioPackets && !this.transcodeAudio) { // ffmpeg reports on the audio it converts
      this.socket.send(this.audioSrtcp.encrypt(report(this.camera.audioSsrc, this.stats.lastAudioSequence, this.audioRtcpSsrc)), this.camera.audioPort, this.camera.address);
    }
  }

  // Switches a classic camera's view to converting its H.264 down to the size asked, for a stream Alexa can't decode.
  async _convertOversized(info, payloadType) {
    const converter = new HevcToH264({ log: this.log });
    this.videoTranscoder = converter;
    try {
      const { smallTier } = await converter.prepare();
      if (this.closed) {
        converter.stop();
        return;
      }
      const size = smallTier ? { width: 640, height: 360 } : { width: this.video.width, height: this.video.height };
      const bitrate = smallTier ? Math.min(this.video.bitrate, 600) : this.video.bitrate;
      const name = ((this.stream.camera && this.stream.camera.name) || 'Camera') + ' camera:';
      this.log(name, `streams H.264 level ${info.level / 10}, above the level ${ALEXA_MAX_H264_LEVEL / 10} Alexa can show; converting to ${size.width}x${size.height}`);
      converter.start({ inputCodec: 'H264', payloadType, bitrate, fps: this.video.fps, scale: size, onRtp: (packet) => this.track.writeRtp(packet) });
    } catch (err) {
      debug('converting oversized video failed', this.sessionId, err.message);
    }
  }

  // An iOS 27 camera takes keyframe requests (RTCP PLI); a classic camera has no way to ask, so they aren't sent to it.
  _requestKeyframe() {
    if (!this.socket || !this.camera || Date.now() - (this.lastKeyframeRequest || 0) < 1000) {
      return;
    }
    this.lastKeyframeRequest = Date.now();
    const { RtcpPayloadSpecificFeedback, PictureLossIndication } = loadWerift();
    const pli = new RtcpPayloadSpecificFeedback({ feedback: new PictureLossIndication({ senderSsrc: this.rtcpSsrc, mediaSsrc: this.camera.ssrc }) });
    this.socket.send(this.srtcp.encrypt(pli.serialize()), this.camera.videoPort, this.camera.address);
  }

  // A camera that stops sending (its Homebridge shut down, its plugin crashed, the network dropped) would otherwise leave
  // Alexa showing a frozen picture until the viewer gives up.
  _checkVideo() {
    const silent = Date.now() - this.lastVideoAt;
    if (this.closed) {
      return;
    }
    if (silent >= this.mediaTimeout) {
      this._stall(`no video from the camera for ${Math.round(silent / 1000)} s`, 'the camera stopped streaming');
      return;
    }
    this._checkDecoding();
  }

  // Alexa asks for a keyframe when it can't decode; a passed-through camera can't be asked for one, so it only recovers
  // at the camera's next keyframe. Asking nonstop means none is getting through: the view would stay blank.
  _checkDecoding() {
    if (this.videoTranscoder || !this.pliRunStart || Date.now() - this.lastPli > PLI_GAP) {
      return;
    }
    const run = this.lastPli - this.pliRunStart; // to the latest request: a run that stopped is not still growing
    const now = receiveBufferDrops();
    const drops = now !== null && this.dropsAtStart !== null ? now - this.dropsAtStart : 0;
    const bufferFull = drops > 0 && this.stats.lost > 0;
    if (run < (bufferFull ? Math.min(BUFFER_EVIDENCE, this.decodeTimeout) : this.decodeTimeout)) {
      return;
    }
    const { packets, lost } = this.stats;
    const losses = `${lost} of ${packets + lost} camera packets lost on arrival` + (drops > 0 ? `; this host dropped ${drops} UDP packets for full receive buffers` : '');
    this._stall(`Alexa couldn't decode the video for ${Math.round(run / 1000)} s (${losses})`,
      bufferFull ? `the camera's keyframes are lost before they reach homebridge-alexa: its ${Math.round(this.receiveBuffer / 1024)} KB UDP receive buffer is too small; raise net.core.rmem_max and net.core.rmem_default (see Troubleshooting)`
        : lost > 0 ? 'the camera\'s video is reaching homebridge-alexa with gaps: check the network between this Homebridge and the camera\'s'
          : 'the camera\'s video reached homebridge-alexa intact, but Alexa couldn\'t decode it: its format, or the network path to Alexa');
  }

  _name() {
    return ((this.stream.camera && this.stream.camera.name) || 'Camera') + ' camera:';
  }

  // Two lines naming the camera: what happened, then our interpretation.
  _report(what, why) {
    // Homebridge's logger methods must be called on the logger
    const error = (...args) => (this.log.error ? this.log.error(...args) : this.log(...args));
    error(this._name(), what);
    error(this._name(), why);
  }

  // Ends the view, saying why.
  _stall(what, why) {
    clearInterval(this.watchdog);
    this._report(what, why);
    this.stateListeners.forEach((listener) => listener('stalled'));
  }

  onConnectionState(listener) {
    this.stateListeners.push(listener);
  }

  async connected() {
    debug('connected', this.sessionId, this.stats);
  }

  async close() {
    if (this.connectedAt && !this.closed) { // one line per view that played, so partial loss shows without debug
      if (this.paramSets) {
        this.stats.paramSets = this.paramSets.stats;
      }
      const { packets, lost, keyframes, plis, nacked } = this.stats;
      this.log(this._name(), `live view ended after ${Math.round((Date.now() - this.connectedAt) / 1000)} s (${packets} video packets, ${lost} lost from the camera, ${nacked} missed by Alexa, ${keyframes} keyframes, ${plis} keyframe requests)`);
    }
    this.closed = true;
    clearInterval(this.rtcpTimer);
    clearInterval(this.watchdog);
    if (this.transcoder) {
      this.transcoder.stop();
    }
    if (this.videoTranscoder) {
      this.videoTranscoder.stop();
    }
    if (this.socket) {
      this.socket.close();
      this.socket = undefined;
    }
    if (this.track) {
      this.track.stop();
      this.audioTrack.stop();
    }
    if (this.pc) {
      await this.pc.close();
    }
    debug('closed', this.sessionId, this.stats);
  }
}

// The profile and level of an H.264 SPS (NAL type 7), alone or in a STAP-A; undefined when the payload carries none.
function h264StreamInfo(payload) {
  if (!payload || payload.length < 4) {
    return undefined;
  }
  const fromSps = (offset) => ({ profile: payload[offset + 1], level: payload[offset + 3] });
  const type = payload[0] & 0x1f;
  if (type === 7) {
    return fromSps(0);
  }
  if (type === 24) {
    for (let i = 1; i + 2 < payload.length;) {
      const size = payload.readUInt16BE(i);
      if ((payload[i + 2] & 0x1f) === 7 && i + 2 + 3 < payload.length) {
        return fromSps(i + 2);
      }
      i += 2 + size;
    }
  }
  return undefined;
}

// An IDR slice, alone or in a STAP-A or the first FU-A fragment.
function isKeyframe(payload) {
  if (!payload || payload.length < 2) {
    return false;
  }
  const type = payload[0] & 0x1f;
  if (type === 5) return true;
  if (type === 28) return (payload[1] & 0x80) !== 0 && (payload[1] & 0x1f) === 5;
  if (type === 24) {
    for (let i = 1; i + 2 < payload.length;) {
      const size = payload.readUInt16BE(i);
      if ((payload[i + 2] & 0x1f) === 5) return true;
      i += 2 + size;
    }
  }
  return false;
}

function createBridge(context) {
  return new WebRTCBridge(context);
}

module.exports = { createBridge, isKeyframe, h264StreamInfo };
