/* global Buffer */
const http = require('http');
const tlv = require('./tlv.js');
const { TierCameraStream, chooseTier } = require('./tierStream.js');

describe('chooseTier', () => {
  const tiers = [{ id: 1, width: 1920, height: 1080 }, { id: 2, width: 1280, height: 720 }, { id: 3, width: 640, height: 360 }];
  test('picks the largest tier that fits, or the smallest when none does', () => {
    expect(chooseTier(tiers, 1280, 720).id).toBe(2);
    expect(chooseTier(tiers, 1920, 1080).id).toBe(1);
    expect(chooseTier(tiers, 320, 240).id).toBe(3);
  });
});

// A camera's Multi-Tier RTP Stream Management service, with the tier lists HAP-NodeJS 2.4 serves (captured from its test camera).
const VIDEO_TIERS = '010102020163031a0104010000000201020304a4060000040280070502380406011e0000031a010402000000020103030400030000040200050502d00206011e0000031a0104030000000201040304b4000000040280020502680106010f';
const AUDIO_TIERS = '01010302016e03180104010000000204c05d0000030104040102050114060101';
const IIDS = { aid: 1, setup: 21, control: 22, videoTiers: 18, audioTiers: 19, active: 16 };

function fakeTierCamera() {
  const state = { controls: [], controlStatus: 0 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => body += c);
    req.on('end', () => {
      res.writeHead(req.method === 'PUT' ? 207 : 200, { 'Content-Type': 'application/hap+json' });
      if (req.method === 'PUT') {
        const write = JSON.parse(body).characteristics[0];
        const value = tlv.decode(Buffer.from(write.value, 'base64'));
        if (write.iid === IIDS.setup) {
          const srtp = tlv.encode(1, 0, 2, Buffer.alloc(16, 7), 3, Buffer.alloc(14, 8));
          state.setup = tlv.encode(1, value[1], 2, 0, 3, tlv.encode(1, 0, 2, '127.0.0.1', 3, tlv.u16(40000), 4, tlv.u16(40002)), 4, srtp, 5, srtp, 6, tlv.u32(111), 7, tlv.u32(222)).toString('base64');
          res.end(JSON.stringify({ characteristics: [{ aid: 1, iid: write.iid, status: 0 }] }));
        } else {
          state.controls.push(value);
          res.end(JSON.stringify({ characteristics: [{ aid: 1, iid: write.iid, status: 0, value: tlv.encode(1, value[1], 2, state.controlStatus).toString('base64') }] }));
        }
      } else {
        const iid = Number(req.url.split('.')[1]);
        const value = { 16: true, 18: Buffer.from(VIDEO_TIERS, 'hex').toString('base64'), 19: Buffer.from(AUDIO_TIERS, 'hex').toString('base64'), 21: state.setup }[iid];
        res.end(JSON.stringify({ characteristics: [{ aid: 1, iid, value }] }));
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port })));
}

describe('TierCameraStream', () => {
  let camera;
  beforeAll(async () => { camera = await fakeTierCamera(); });
  afterAll(() => camera.server.close());
  const open = () => new TierCameraStream({ host: '127.0.0.1', port: camera.port, pin: '031-45-154', camera: IIDS });
  const setup = (stream) => stream.setup({ address: '127.0.0.1', videoPort: 1, audioPort: 2, srtpKey: Buffer.alloc(16), srtpSalt: Buffer.alloc(14) });

  test('reads HEVC video and Opus audio tiers', async () => {
    const stream = open();
    await expect(stream.audioCodecs()).resolves.toEqual([{ codec: 'opus', sampleRates: [48] }]);
    expect(stream.videoCodec).toBe('hevc');
    expect(stream.videoPayloadType).toBe(99);
    expect(stream.encryptsWithOwnKey).toBe(true);
    await stream.stop();
  });

  test('starts the tier closest to the size asked, with its single audio tier and our SSRCs, then ends it', async () => {
    camera.state.controls = [];
    const stream = open();
    const answer = await setup(stream);
    expect(answer).toMatchObject({ videoPort: 40000, audioPort: 40002, ssrc: 111, audioSsrc: 222 });
    await stream.start({ width: 1280, height: 720 });
    const start = camera.state.controls[0];
    expect(start[1]).toEqual(stream.sessionId);
    expect(start[2][0]).toBe(2); // Start
    expect(start[3].readUInt32LE()).toBe(2); // the 1280x720 tier
    expect(start[4].readUInt32LE()).toBe(stream.videoSsrcOurs);
    expect(start[5].readUInt32LE()).toBe(1); // the audio tier
    await stream.stop();
    expect(camera.state.controls[1][2][0]).toBe(1); // End
  });

  test('reports a refused start with the raw status', async () => {
    camera.state.controlStatus = 3;
    const stream = open();
    await setup(stream);
    await expect(stream.start()).rejects.toMatchObject({ type: 'ENDPOINT_BUSY', raw: 'RTP Streaming Control answered status 3 (busy)' });
    camera.state.controlStatus = 0;
    await stream.stop();
  });
});
