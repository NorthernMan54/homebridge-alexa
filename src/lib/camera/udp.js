// UDP helpers shared by the media bridge and the audio converter.
const dgram = require('dgram');
const fs = require('fs');

const RECEIVE_BUFFER_SIZES = [8, 4, 2, 1].map((mb) => mb * 1024 * 1024);

function bindSocket(address, port = 0) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    socket.once('error', reject);
    socket.bind(port, address, () => {
      socket.removeListener('error', reject);
      resolve(socket);
    });
  });
}

// A free UDP port, for a process that binds it itself.
async function freePort(address) {
  const socket = await bindSocket(address);
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

// The local address a host routes back to.
function localAddressFor(host) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    socket.on('error', reject);
    socket.connect(9, host, () => {
      const address = socket.address().address;
      socket.close();
      resolve(address);
    });
  });
}

// A camera on the same host writes each keyframe to our socket in one burst, faster than Node reads it; the kernel holds
// the burst only if the buffer is big enough. Linux grants up to twice net.core.rmem_max without an error, and macOS
// refuses a size over its limit, so ask for the largest that's accepted. Returns the size granted.
function growReceiveBuffer(socket) {
  for (const size of RECEIVE_BUFFER_SIZES) {
    try {
      socket.setRecvBufferSize(size);
      break;
    } catch { /* over this platform's limit: try smaller */ }
  }
  return socket.getRecvBufferSize();
}

// UDP packets the kernel dropped because a socket's receive buffer was full, host-wide; null where it isn't reported.
function receiveBufferDrops(snmp = '/proc/net/snmp') {
  try {
    const [names, values] = fs.readFileSync(snmp, 'utf8').split('\n').filter((l) => l.startsWith('Udp:')).map((l) => l.trim().split(/\s+/));
    const drops = Number(values[names.indexOf('RcvbufErrors')]);
    return Number.isFinite(drops) ? drops : null;
  } catch {
    return null;
  }
}

module.exports = { bindSocket, freePort, localAddressFor, growReceiveBuffer, receiveBufferDrops };
