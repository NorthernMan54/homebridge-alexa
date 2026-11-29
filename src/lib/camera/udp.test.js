/* global Buffer */
const fs = require('fs');
const os = require('os');
const path = require('path');
const dgram = require('dgram');
const { bindSocket, growReceiveBuffer, receiveBufferDrops } = require('./udp.js');

const KEYFRAME = 170; // packets in a keyframe from the camera that showed this (UniFi Protect, 1.5 Mbps)
const PACKET = 1216; // their UDP payload

describe('receiveBufferDrops', () => {
  test('reads RcvbufErrors from /proc/net/snmp', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'snmp-')), 'snmp');
    fs.writeFileSync(file, [
      'Ip: Forwarding DefaultTTL',
      'Ip: 1 64',
      'Udp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors IgnoredMulti MemErrors',
      'Udp: 60987091 3562 13027 1723144 13027 0 0 279970 0',
      'UdpLite: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors IgnoredMulti MemErrors',
      'UdpLite: 0 0 0 0 0 0 0 0 0',
    ].join('\n'));
    expect(receiveBufferDrops(file)).toBe(13027);
  });

  test('is null where the kernel doesn\'t report it', () => {
    expect(receiveBufferDrops('/nonexistent/snmp')).toBeNull();
  });
});

describe('growReceiveBuffer', () => {
  // The camera's plugin on the same host writes a whole keyframe over loopback before we read any of it. Sending from
  // this thread is the worst case: nothing is read until the burst is over, so the buffer must hold all of it. A stock
  // Linux buffer (212,992 bytes) doesn't; what growReceiveBuffer gets there (twice net.core.rmem_max) does.
  test('holds a keyframe burst written all at once', async () => {
    const socket = await bindSocket('127.0.0.1');
    const granted = growReceiveBuffer(socket);
    expect(granted).toBeGreaterThan(0);
    let received = 0;
    socket.on('message', () => received++);
    const sender = dgram.createSocket('udp4');
    const payload = Buffer.alloc(PACKET);
    await new Promise((resolve) => {
      let sent = 0;
      for (let i = 0; i < KEYFRAME; i++) {
        sender.send(payload, socket.address().port, '127.0.0.1', () => ++sent === KEYFRAME && resolve());
      }
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect({ granted, received }).toEqual({ granted, received: KEYFRAME });
    sender.close();
    socket.close();
  });
});
