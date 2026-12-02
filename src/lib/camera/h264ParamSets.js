// Regroups a camera's H.264 parameter sets with its keyframes.
//
// Some cameras (Hikvision ECI-T24F2, Eufy through UniFi Protect) send SPS/PPS in their own packets with a
// different RTP timestamp from the IDR that follows. Apple's decoder (VideoToolbox, as in the Alexa app on
// iPhone) won't start on that, and the view stays black. This holds back packets that carry only SPS/PPS
// and sends them as one STAP-A with the IDR's timestamp, once per keyframe. Sequence numbers are renumbered
// so they stay contiguous for Alexa's loss detection. H.264 passthrough only, never HEVC.

const { Buffer } = require('buffer');

const NAL_IDR = 5;
const NAL_SPS = 7;
const NAL_PPS = 8;
const NAL_STAP_A = 24;
const NAL_FU_A = 28;

// The NAL units in an RTP payload: one, or each one in a STAP-A. An FU-A fragment is reported by the type it carries.
function nalUnits(payload) {
  if (!payload || payload.length < 1) {
    return [];
  }
  const type = payload[0] & 0x1f;
  if (type === NAL_STAP_A) {
    const units = [];
    for (let i = 1; i + 2 <= payload.length;) {
      const size = payload.readUInt16BE(i);
      if (size === 0 || i + 2 + size > payload.length) {
        break;
      }
      units.push(payload.subarray(i + 2, i + 2 + size));
      i += 2 + size;
    }
    return units;
  }
  return [payload];
}

const typeOf = (unit) => unit[0] & 0x1f;

// An IDR slice, alone, in a STAP-A, or the first FU-A fragment of one.
function startsIdr(payload) {
  const type = payload[0] & 0x1f;
  if (type === NAL_FU_A) {
    return payload.length > 1 && (payload[1] & 0x80) !== 0 && (payload[1] & 0x1f) === NAL_IDR;
  }
  return nalUnits(payload).some(unit => typeOf(unit) === NAL_IDR);
}

function stapA(units) {
  const parts = [Buffer.from([(units[0][0] & 0x60) | NAL_STAP_A])];
  units.forEach(unit => {
    const size = Buffer.alloc(2);
    size.writeUInt16BE(unit.length);
    parts.push(size, unit);
  });
  return Buffer.concat(parts);
}

class H264ParamSetFixer {
  constructor() {
    this.sps = undefined;
    this.pps = undefined;
    this.offset = 0; // added minus held-back packets, applied to every sequence number
    this.sentFor = undefined; // timestamp of the keyframe the parameter sets were last sent with
    this.stats = { held: 0, inserted: 0 };
  }

  // Takes one camera RTP packet (werift RtpPacket) and returns the packets to send, in order.
  process(packet) {
    const payload = packet.payload;
    if (!payload || payload.length < 1 || ((payload[0] & 0x1f) === NAL_FU_A && !startsIdr(payload))) {
      return [this._renumber(packet)];
    }
    const units = nalUnits(payload);
    const types = units.map(typeOf);

    // Only SPS/PPS: keep them for the next keyframe and send nothing now
    if (types.length > 0 && types.every(type => type === NAL_SPS || type === NAL_PPS)) {
      units.forEach(unit => {
        if (typeOf(unit) === NAL_SPS) this.sps = Buffer.from(unit);
        else this.pps = Buffer.from(unit);
      });
      this.offset--;
      this.stats.held++;
      return [];
    }

    if (startsIdr(payload)) {
      const timestamp = packet.header.timestamp;
      const carriesParams = types.includes(NAL_SPS);
      if (!carriesParams && this.sps && this.pps && this.sentFor !== timestamp) {
        this.sentFor = timestamp;
        const params = this._clone(packet, stapA([this.sps, this.pps]));
        params.header.marker = false;
        const out = [this._renumber(params)];
        this.offset++;
        this.stats.inserted++;
        out.push(this._renumber(packet));
        return out;
      }
      if (carriesParams) {
        this.sentFor = timestamp;
      }
    }
    return [this._renumber(packet)];
  }

  _renumber(packet) {
    packet.header.sequenceNumber = (packet.header.sequenceNumber + this.offset) & 0xffff;
    return packet;
  }

  // A new packet like this one with another payload, built with the same werift classes.
  _clone(packet, payload) {
    const header = new packet.header.constructor(Object.assign({}, packet.header));
    return new packet.constructor(header, payload);
  }
}

module.exports = { H264ParamSetFixer, nalUnits, startsIdr };
