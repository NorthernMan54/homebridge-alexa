/* global Buffer */
const { RtpPacket, RtpHeader } = require('werift');
const { H264ParamSetFixer, nalUnits, startsIdr } = require('./h264ParamSets.js');

const SPS = Buffer.from([0x67, 0x42, 0x00, 0x28, 0xaa]);
const PPS = Buffer.from([0x68, 0xce, 0x3c, 0x80]);
const IDR = Buffer.from([0x65, 0x88, 0x84, 0x00]);
const SLICE = Buffer.from([0x41, 0x9a, 0x00]);

function stap(...units) {
  const parts = [Buffer.from([0x78])];
  units.forEach(u => parts.push(Buffer.from([u.length >> 8, u.length & 0xff]), u));
  return Buffer.concat(parts);
}
const fuA = (start, type) => Buffer.from([0x7c, (start ? 0x80 : 0) | type, 0x01, 0x02]);
const packet = (sequenceNumber, timestamp, payload, marker = false) =>
  new RtpPacket(new RtpHeader({ sequenceNumber, timestamp, payloadType: 99, ssrc: 1234, marker }), payload);
const view = (packets) => packets.map(p => [p.header.sequenceNumber, p.header.timestamp, nalUnits(p.payload).map(u => u[0] & 0x1f)]);

describe('H264ParamSetFixer', () => {
  test('moves SPS/PPS sent apart, with another timestamp, in front of the IDR at its timestamp', () => {
    const fixer = new H264ParamSetFixer();
    const out = [
      packet(100, 1000, stap(SPS, PPS)),
      packet(101, 4000, fuA(true, 5)),
      packet(102, 4000, fuA(false, 5), true),
      packet(103, 7000, SLICE, true),
    ].flatMap(p => fixer.process(p));
    expect(view(out)).toEqual([
      [100, 4000, [7, 8]],
      [101, 4000, [28]],
      [102, 4000, [28]],
      [103, 7000, [1]],
    ]);
    expect(out[0].header.marker).toBe(false);
    expect(out[0].header.ssrc).toBe(1234);
    expect(out[0].header.payloadType).toBe(99);
  });

  test('handles SPS and PPS in separate packets', () => {
    const fixer = new H264ParamSetFixer();
    const out = [packet(10, 1, SPS), packet(11, 1, PPS), packet(12, 2, IDR, true), packet(13, 3, SLICE, true)]
      .flatMap(p => fixer.process(p));
    expect(view(out)).toEqual([[10, 2, [7, 8]], [11, 2, [5]], [12, 3, [1]]]);
  });

  test('sends the parameter sets once per keyframe, not with every IDR fragment', () => {
    const fixer = new H264ParamSetFixer();
    const out = [packet(1, 1, stap(SPS, PPS)), packet(2, 9, IDR), packet(3, 9, IDR, true)].flatMap(p => fixer.process(p));
    expect(view(out).map(v => v[2])).toEqual([[7, 8], [5], [5]]);
  });

  test('leaves a STAP-A that already carries SPS/PPS with the IDR untouched', () => {
    const fixer = new H264ParamSetFixer();
    const out = [packet(1, 5, stap(SPS, PPS, IDR), true), packet(2, 6, SLICE, true)].flatMap(p => fixer.process(p));
    expect(view(out)).toEqual([[1, 5, [7, 8, 5]], [2, 6, [1]]]);
  });

  test('passes an IDR through when no parameter sets were seen', () => {
    const fixer = new H264ParamSetFixer();
    expect(view(fixer.process(packet(7, 1, IDR, true)))).toEqual([[7, 1, [5]]]);
  });

  test('keeps sequence numbers contiguous across wraparound', () => {
    const fixer = new H264ParamSetFixer();
    const out = [packet(65534, 1, SPS), packet(65535, 1, PPS), packet(0, 2, IDR, true), packet(1, 3, SLICE, true)]
      .flatMap(p => fixer.process(p));
    expect(out.map(p => p.header.sequenceNumber)).toEqual([65534, 65535, 0]);
  });

  test('startsIdr spots an IDR alone, in a STAP-A, or as the first FU-A fragment', () => {
    expect(startsIdr(IDR)).toBe(true);
    expect(startsIdr(stap(SPS, IDR))).toBe(true);
    expect(startsIdr(fuA(true, 5))).toBe(true);
    expect(startsIdr(fuA(false, 5))).toBe(false);
    expect(startsIdr(SLICE)).toBe(false);
  });
});
