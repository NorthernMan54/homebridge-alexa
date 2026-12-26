/* global Buffer */
// Reproduces keyframes lost to a small UDP receive buffer: a camera on the same host writes each keyframe to our
// socket over loopback in one burst, faster than a busy Node event loop reads it.
//
//   node burst-repro.js <mode> [busyMs]
//     mode: plain  - read on the main thread with the default buffer
//           max    - also ask for a large buffer (Linux grants up to twice net.core.rmem_max)
//           worker - read on a worker thread, buffer as for max
//     busyMs: how long the main thread blocks, every 50 ms, to stand in for a busy Homebridge (default 0)
//
// Prints one JSON line: packets sent and received, keyframes lost, the buffer granted, and the kernel's RcvbufErrors.
const dgram = require('dgram');
const fs = require('fs');
const process = require('process');
const { fork } = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const PACKET = 1216; // our video packets' UDP payload, from the Mac capture
const KEYFRAME = Number(process.env.KEYFRAME) || 170; // packets per keyframe, from the skyler capture
const FRAMES = 30; // P-frames per second between keyframes, one packet each
const SECONDS = 5;
const BIG_BUFFER = 8 * 1024 * 1024;

function rcvbufErrors() {
  try {
    const lines = fs.readFileSync('/proc/net/snmp', 'utf8').split('\n').filter((l) => l.startsWith('Udp:'));
    const [names, values] = lines.map((l) => l.split(/\s+/));
    return Number(values[names.indexOf('RcvbufErrors')]);
  } catch {
    return null;
  }
}

function openSocket(big) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    socket.bind(0, '127.0.0.1', () => {
      if (big) {
        try {
          socket.setRecvBufferSize(BIG_BUFFER);
        } catch { /* capped quietly on Linux; refused on some platforms */ }
      }
      resolve(socket);
    });
  });
}

// The camera: a separate process, like the camera plugin's ffmpeg, writing each keyframe in a tight loop.
function camera(port) {
  const socket = dgram.createSocket('udp4');
  let sequence = 0;
  const send = (n) => {
    for (let i = 0; i < n; i++) {
      const payload = Buffer.alloc(PACKET); // one per packet: send() is asynchronous
      payload.writeUInt32BE(sequence++, 0);
      socket.send(payload, port, '127.0.0.1');
    }
  };
  let tick = 0;
  const timer = setInterval(() => {
    send(tick % FRAMES === 0 ? KEYFRAME : 1);
    if (++tick === SECONDS * FRAMES) {
      clearInterval(timer);
      setTimeout(() => process.send({ sent: sequence }, () => process.exit(0)), 200);
    }
  }, 1000 / FRAMES);
}

if (process.argv[2] === 'camera') {
  camera(Number(process.argv[3]));
} else if (!isMainThread) {
  // Worker reader: owns the socket, forwards packets to the main thread in batches.
  openSocket(workerData.big).then((socket) => {
    let batch = [];
    socket.on('message', (msg) => {
      batch.push(msg.readUInt32BE(0));
      if (batch.length === 1) {
        setImmediate(() => {
          parentPort.postMessage(batch);
          batch = [];
        });
      }
    });
    parentPort.postMessage({ port: socket.address().port, buffer: socket.getRecvBufferSize() });
  });
} else {
  const mode = process.argv[2] || 'plain';
  const busyMs = Number(process.argv[3] || 0);
  const received = new Set();
  const errorsBefore = rcvbufErrors();
  let buffer;

  const busy = busyMs ? setInterval(() => {
    const until = Date.now() + busyMs;
    while (Date.now() < until) { /* a busy Homebridge */ }
  }, 50) : null;

  const start = (port) => {
    const child = fork(__filename, ['camera', String(port)]);
    child.on('message', ({ sent }) => {
      setTimeout(() => {
        clearInterval(busy);
        const lostKeyframes = Array.from({ length: SECONDS }, (_, s) => s * (KEYFRAME + FRAMES - 1))
          .filter((first) => Array.from({ length: KEYFRAME }, (_, i) => first + i).some((n) => !received.has(n))).length;
        const errorsAfter = rcvbufErrors();
        console.log(JSON.stringify({
          mode, busyMs, buffer, sent, received: received.size, lost: sent - received.size,
          keyframesLost: `${lostKeyframes}/${SECONDS}`, rcvbufErrors: errorsAfter === null ? null : errorsAfter - errorsBefore,
        }));
        process.exit(0);
      }, 300);
    });
  };

  if (mode === 'worker') {
    const worker = new Worker(__filename, { workerData: { big: true } });
    worker.on('message', (msg) => {
      if (Array.isArray(msg)) {
        msg.forEach((n) => received.add(n));
      } else {
        buffer = msg.buffer;
        start(msg.port);
      }
    });
  } else {
    openSocket(mode === 'max').then((socket) => {
      buffer = socket.getRecvBufferSize();
      socket.on('message', (msg) => received.add(msg.readUInt32BE(0)));
      start(socket.address().port);
    });
  }
}
