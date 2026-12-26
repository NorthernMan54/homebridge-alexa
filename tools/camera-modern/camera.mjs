// A camera in the iOS 27 form on HAP-NodeJS 2.4 (patched by patch-insecure.js), published in insecure mode like
// `homebridge -I`. Its tiers stream ffmpeg's test pattern as HEVC with an Opus tone, as UniFi Protect's cameras do on 2.4.
//   node camera.mjs        (CAM_PORT, default 51910)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { Accessory, CameraController, CameraSensorIntent, CameraVideoQuality, Categories, HAPStorage, onCameraProblem, uuid } from '@homebridge/hap-nodejs';

const require = createRequire(import.meta.url);
const FFMPEG = require('../../node_modules/ffmpeg-for-homebridge') || 'ffmpeg'; // Homebridge's build, with libx265
const PORT = Number(process.env.CAM_PORT || 51910);
HAPStorage.setCustomStoragePath(new URL('./persist', import.meta.url).pathname);

function tierDemandStarted(stream) {
  const { tier } = stream;
  const args = [
    '-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', `testsrc2=size=${tier.width}x${tier.height}:rate=${tier.frameRate}`,
    '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-map', '0:v:0', '-c:v', 'libx265', '-preset', 'ultrafast', '-tune', 'zerolatency', '-forced-idr', '1',
    '-x265-params', `keyint=${tier.frameRate}:min-keyint=${tier.frameRate}:scenecut=0:log-level=error`,
    '-b:v', `${tier.bitrate}k`, '-maxrate', `${tier.peakBitrate}k`, '-bufsize', `${tier.peakBitrate}k`,
    '-map', '1:a:0', '-c:a', 'libopus', '-application', 'lowdelay', '-frame_duration', '20', '-ar', '48000', '-ac', '1', '-b:a', '24000',
    '-f', 'mp4', '-movflags', 'empty_moov+default_base_moof', '-frag_duration', String(Math.round(1000000 / tier.frameRate)), 'pipe:1',
  ];
  console.log('[camera] tier %s %dx%d@%d started', tier.id, tier.width, tier.height, tier.frameRate);
  const encoder = stream.use(spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'inherit'] }));
  encoder.on('error', (error) => stream.fail(error.message));
  encoder.stdout.on('data', (chunk) => stream.write(chunk));
}

const accessory = new Accessory('Modern Camera', uuid.generate('homebridge-alexa:camera-modern'));
onCameraProblem(accessory.UUID, (problem) => console.log(`[camera] ${problem.level}: ${problem.sentence}`));
accessory.configureController(new CameraController({
  cameraCapabilities: {
    snapshot: async () => Buffer.alloc(0),
    streaming: { delegate: { tierDemandStarted } },
    videoSensors: [{
      audio: { bitrate: 24 },
      dimensions: { height: 1080, width: 1920 },
      intent: CameraSensorIntent.MAIN,
      tiers: [
        { id: 1, quality: CameraVideoQuality.HIGH, width: 1920, height: 1080, frameRate: 30, bitrate: 1700 },
        { id: 2, quality: CameraVideoQuality.MEDIUM, width: 1280, height: 720, frameRate: 30, bitrate: 768 },
        { id: 3, quality: CameraVideoQuality.LOW, width: 640, height: 360, frameRate: 15, bitrate: 180 },
      ],
      uuid: uuid.generate('homebridge-alexa:camera-modern:sensor'),
    }],
  },
  sensors: { motion: true },
}));

await accessory.publish({ category: Categories.CAMERA, pincode: '031-45-154', username: 'C2:5E:7A:31:94:E9', port: PORT }, true);
console.log(`[camera] published on port ${PORT} (insecure)`);
