/* global Buffer */
// TLV8 encoding as HAP uses it for camera characteristics.

/**
 * Encode type/value pairs. A value is a Buffer, a number (one byte) or a string (UTF-8).
 * Values longer than 255 bytes are split into consecutive fragments of the same type.
 */
function encode(...pairs) {
  const out = [];
  for (let i = 0; i < pairs.length; i += 2) {
    const type = pairs[i];
    let value = pairs[i + 1];
    if (typeof value === 'number') value = Buffer.from([value]);
    if (typeof value === 'string') value = Buffer.from(value);
    if (value.length === 0) out.push(Buffer.from([type, 0]));
    for (let offset = 0; offset < value.length; offset += 255) {
      const chunk = value.subarray(offset, offset + 255);
      out.push(Buffer.from([type, chunk.length]), chunk);
    }
  }
  return Buffer.concat(out);
}

/**
 * Decode a TLV8 buffer into { type: Buffer }, joining fragments of the same type.
 */
function decode(buffer) {
  const result = {};
  let last = -1;
  for (let i = 0; i + 1 < buffer.length;) {
    const type = buffer[i];
    const length = buffer[i + 1];
    const value = buffer.subarray(i + 2, i + 2 + length);
    result[type] = (type === last && result[type]) ? Buffer.concat([result[type], value]) : value;
    last = type;
    i += 2 + length;
  }
  return result;
}

/**
 * Decode a TLV8 buffer into an ordered list of [type, Buffer], joining fragments. Unlike decode, keeps
 * repeated types, such as the codec entries of a Supported Audio Stream Configuration, which a
 * zero-length separator (type 0) keeps apart.
 */
function decodeList(buffer) {
  const result = [];
  let last = -1;
  let lastLength = 0;
  for (let i = 0; i + 1 < buffer.length;) {
    const type = buffer[i];
    const length = buffer[i + 1];
    const value = buffer.subarray(i + 2, i + 2 + length);
    if (type === last && lastLength === 255 && result.length) {
      result[result.length - 1][1] = Buffer.concat([result[result.length - 1][1], value]);
    } else if (type !== 0) {
      result.push([type, value]);
    }
    last = type;
    lastLength = length;
    i += 2 + length;
  }
  return result;
}

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const f32 = (n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };

module.exports = { encode, decode, decodeList, u16, u32, f32 };
