/* global Buffer */
const crypto = require('crypto');
const { spawn } = require('child_process');
const { AacEldToOpus, findFfmpeg, sdp, AAC_ELD_16K_CONFIG } = require('./transcoder.js');

describe('AAC-ELD SDP', () => {
  test('describes 16 kHz AAC-ELD over SRTP with the camera\'s key', () => {
    const key = Buffer.alloc(16, 1), salt = Buffer.alloc(14, 2);
    const text = sdp({ cameraAddress: '10.0.0.5', port: 40000, payloadType: 110, srtpKey: key, srtpSalt: salt });
    expect(text).toContain('m=audio 40000 RTP/SAVP 110');
    expect(text).toContain('a=rtpmap:110 MPEG4-GENERIC/16000/1');
    expect(text).toContain(`config=${AAC_ELD_16K_CONFIG}`);
    expect(text).toContain(`inline:${Buffer.concat([key, salt]).toString('base64')}`);
  });
});

// Needs Homebridge's ffmpeg (or one with libfdk_aac and libopus) to encode AAC-ELD as camera plugins do.
const ffmpeg = findFfmpeg();
const describeWithFfmpeg = ffmpeg && ffmpeg.fdk ? describe : describe.skip;

describeWithFfmpeg('AacEldToOpus', () => {
  test('turns a camera\'s SRTP AAC-ELD into Opus RTP', async () => {
    const key = crypto.randomBytes(16), salt = crypto.randomBytes(14);
    const transcoder = new AacEldToOpus();
    const port = await transcoder.prepare('127.0.0.1');
    const packets = [];
    transcoder.start({ cameraAddress: '127.0.0.1', srtpKey: key, srtpSalt: salt, payloadType: 110, onRtp: (packet) => packets.push(packet) });

    // The camera: a tone in AAC-ELD, 16 kHz mono, as homebridge-camera-ffmpeg sends it.
    const camera = spawn(ffmpeg.path, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '3',
      '-c:a', 'libfdk_aac', '-profile:a', 'aac_eld', '-flags', '+global_header', '-ar', '16000', '-ac', '1', '-b:a', '24k', '-payload_type', '110',
      '-f', 'rtp', '-srtp_out_suite', 'AES_CM_128_HMAC_SHA1_80', '-srtp_out_params', Buffer.concat([key, salt]).toString('base64'),
      `srtp://127.0.0.1:${port}?pkt_size=188`], { stdio: 'ignore' });
    await new Promise((resolve) => camera.on('exit', resolve));
    await new Promise((resolve) => setTimeout(resolve, 300));
    transcoder.stop();

    expect(packets.length).toBeGreaterThan(80); // 20 ms Opus packets for most of 3 seconds
    expect(packets[0][1] & 0x7f).toBe(111);
  }, 15000);
});


describe('finding ffmpeg', () => {
  test('falls back to an ffmpeg on the PATH when ffmpeg-for-homebridge is not installed', () => {
    jest.isolateModules(() => {
      jest.doMock('ffmpeg-for-homebridge', () => { throw new Error('Cannot find module'); });
      const found = require('./transcoder.js').findFfmpeg();
      // An ffmpeg on the PATH with libopus, or none at all: never the bundled binary
      expect(found === null || found.path === 'ffmpeg').toBe(true);
      jest.dontMock('ffmpeg-for-homebridge');
    });
  });
});

describeWithFfmpeg('AacEldToOpus lifecycle', () => {
  test('logs when ffmpeg stops on its own, but not when stopped', async () => {
    const log = jest.fn();
    const transcoder = new AacEldToOpus({ log });
    await transcoder.prepare('127.0.0.1');
    transcoder.start({ cameraAddress: '127.0.0.1', srtpKey: crypto.randomBytes(16), srtpSalt: crypto.randomBytes(14), onRtp: () => { } });
    const exited = new Promise((resolve) => transcoder.process.on('exit', resolve));
    transcoder.process.kill('SIGKILL'); // a crash, not a stop
    await exited;
    expect(log).toHaveBeenCalledWith('Camera audio converter stopped unexpectedly', expect.anything());
    transcoder.stop();
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('choosing the H.264 encoder for converted video', () => {
  const { videoEncoderCandidates, prefersSmallTier } = require('./transcoder.js');
  const names = (platform, arch) => videoEncoderCandidates(platform, arch).map((c) => c.name);

  test('tries the platform\'s hardware encoder first, always ending with libx264', () => {
    expect(names('darwin', 'arm64')).toEqual(['h264_videotoolbox', 'libx264']);
    expect(names('linux', 'x64')).toEqual(['h264_qsv', 'libx264']);
    expect(names('linux', 'arm64')).toEqual(['h264_v4l2m2m', 'libx264']);
    expect(names('linux', 'arm')).toEqual(['h264_v4l2m2m', 'libx264']);
    expect(names('win32', 'x64')).toEqual(['libx264']);
    expect(videoEncoderCandidates('darwin', 'arm64')[0].decode).toEqual(['-hwaccel', 'videotoolbox']);
  });

  test('asks for the small tier only on ARM converting in software', () => {
    const [hardware, software] = [{ hardware: true }, { hardware: false }];
    expect(prefersSmallTier(software, 'arm64')).toBe(true);
    expect(prefersSmallTier(software, 'arm')).toBe(true);
    expect(prefersSmallTier(hardware, 'arm64')).toBe(false);
    expect(prefersSmallTier(software, 'x64')).toBe(false);
  });
});
