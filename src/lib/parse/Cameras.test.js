var Homebridges = require('./Homebridges.js').Homebridges;

const devices = require('../../../test/endPoints.test.json');

function discover(cameras) {
  const context = { routines: false, speakers: [], deviceListHandling: 'none', deviceList: [], cameras: cameras };
  return new Homebridges(devices, context).toAlexa(context, null).event.payload.endpoints;
}

const rtc = (endpoint) => endpoint.capabilities.find(c => c.interface === 'Alexa.RTCSessionController');

describe('Camera discovery', () => {
  const off = discover(false);
  const on = discover(true);

  test('cameras are not exposed unless enabled', () => {
    expect(off.filter(rtc)).toHaveLength(0);
  });

  test('each camera is one endpoint with RTCSessionController', () => {
    const cameras = on.filter(rtc);
    expect(cameras.map(e => e.friendlyName).sort()).toEqual(['Backyard', 'Canoe 5036', 'DEVICE Sidedoor', 'Deck 6EED', 'Driveway 8E52', 'Porch Doorbell']);
    cameras.forEach(endpoint => {
      expect(rtc(endpoint)).toEqual({
        type: 'AlexaInterface',
        interface: 'Alexa.RTCSessionController',
        version: '3',
        configuration: { isFullDuplexAudioSupported: false }
      });
      expect(endpoint.displayCategories[0]).toBe('CAMERA');
      expect(endpoint.capabilities.filter(c => c.interface === 'Alexa')).toHaveLength(1);
    });
  });

  test('each camera reports EndpointHealth from its streaming Active characteristic', () => {
    const driveway = on.find(e => e.friendlyName === 'Driveway 8E52');
    expect(driveway.capabilities.find(c => c.interface === 'Alexa.EndpointHealth')).toEqual({
      type: 'AlexaInterface', interface: 'Alexa.EndpointHealth', version: '3',
      properties: { supported: [{ name: 'connectivity' }], proactivelyReported: false, retrievable: true }
    });
    expect(JSON.parse(driveway.cookie.ReportState)).toEqual([expect.objectContaining({ interface: 'Alexa.EndpointHealth', aid: 1, iid: 21 })]);
  });

  test('camera endpoints pass the Alexa discovery schema', () => {
    const validate = require('is-my-json-valid')(require('../alexa_smart_home_message_schema.json'));
    on.filter(rtc).forEach(endpoint => {
      const message = { event: { header: { namespace: 'Alexa.Discovery', name: 'Discover.Response', payloadVersion: '3', messageId: 'a1b2c3d4-0000-4000-8000-000000000000' }, payload: { endpoints: [endpoint] } } };
      expect(validate(message)).toBe(true);
    });
  });

  test('cookie carries the first stream service iids', () => {
    const driveway = on.find(e => e.friendlyName === 'Driveway 8E52');
    expect(JSON.parse(driveway.cookie.Camera)).toMatchObject({ name: 'Driveway 8E52', aid: 1, selected: 15, setup: 16, status: 17, active: 21 });
    expect(JSON.parse(driveway.cookie.Camera).deviceID).toBeDefined();
  });

  test('a doorbell with a camera is one video doorbell endpoint, keeping its endpointId', () => {
    const porchOff = off.filter(e => e.friendlyName === 'Porch Doorbell' && e.displayCategories.includes('DOORBELL'));
    const porchOn = on.filter(e => e.friendlyName === 'Porch Doorbell' && e.displayCategories.includes('DOORBELL'));
    expect(porchOff).toHaveLength(1);
    expect(porchOn).toHaveLength(1);
    expect(porchOn[0].endpointId).toBe(porchOff[0].endpointId);
    expect(porchOn[0].displayCategories).toEqual(['CAMERA', 'DOORBELL']);
    expect(JSON.parse(porchOn[0].cookie.Camera).name).toBe('Porch Doorbell');
    const interfaces = porchOn[0].capabilities.map(c => c.interface);
    expect(interfaces).toEqual(expect.arrayContaining(['Alexa', 'Alexa.DoorbellEventSource', 'Alexa.RTCSessionController', 'Alexa.EndpointHealth']));
    expect(JSON.parse(porchOn[0].cookie.ReportState).map(r => r.interface)).toContain('Alexa.EndpointHealth');
  });

  test('all other endpoints are unchanged, apart from camera motion sensors', () => {
    const cameraNames = on.filter(rtc).map(e => e.friendlyName);
    const cameraMotion = (e) => e.displayCategories[0] === 'MOTION_SENSOR' && cameraNames.includes(e.friendlyName);
    expect(on.filter(cameraMotion)).toHaveLength(0);
    const changed = (e) => rtc(e) || e.cookie.Camera;
    const offIds = new Set(on.filter(changed).map(e => e.endpointId));
    expect(on.filter(e => !changed(e))).toEqual(off.filter(e => !offIds.has(e.endpointId) && !cameraMotion(e)));
    expect(on).toHaveLength(off.length + 5 - off.filter(cameraMotion).length);
  });
});

describe('Camera side services', () => {
  // A UniFi Protect camera: motion sensor, microphone, recording management, operating mode and stream services.
  const camera = require('../../../test/cameraSideServices.test.json');
  const endpoints = (cameras) => {
    const context = { routines: false, speakers: [], deviceListHandling: 'none', deviceList: [], cameras };
    return new Homebridges(camera, context).toAlexa(context, null).event.payload.endpoints
      .map(e => `${e.friendlyName} ${e.displayCategories.join('/')} ${e.capabilities.filter(c => c.interface !== 'Alexa').map(c => c.interface).join(',')}`);
  };

  test('with cameras on, the camera replaces its microphone, recording switch and motion sensor', () => {
    expect(endpoints(true).sort()).toEqual([
      'Driveway CAMERA Alexa.RTCSessionController,Alexa.EndpointHealth',
    ]);
  });

  test('with cameras on, a motion sensor with its own name is kept', () => {
    const people = JSON.parse(JSON.stringify(camera));
    people[0].accessories.accessories.forEach(accessory => accessory.services.filter(s => s.type.startsWith('00000085')).forEach(sensor => {
      sensor.characteristics.find(c => c.type.startsWith('00000023')).value = 'Driveway People';
    }));
    const context = { routines: false, speakers: [], deviceListHandling: 'none', deviceList: [], cameras: true };
    expect(new Homebridges(people, context).toAlexa(context, null).event.payload.endpoints.map(e => e.friendlyName).sort()).toEqual(['Driveway', 'Driveway People']);
  });

  test('with cameras off, camera side services are dropped', () => {
    expect(endpoints(false).sort()).toEqual([
      'Driveway MOTION_SENSOR Alexa.MotionSensor',
    ]);
  });
});

describe('Camera EndpointHealth state', () => {
  const messages = require('./messages.js');
  const element = { interface: 'Alexa.EndpointHealth', aid: 2, iid: 26 };
  const state = (characteristic) => messages.stateToProperties({ elements: [element] }, [characteristic])[0];

  test('OK while streaming is on, UNREACHABLE when off or unreadable', () => {
    expect(state({ aid: 2, iid: 26, value: 1 })).toMatchObject({ namespace: 'Alexa.EndpointHealth', name: 'connectivity', value: { value: 'OK' } });
    expect(state({ aid: 2, iid: 26, value: 0 }).value).toEqual({ value: 'UNREACHABLE' });
    expect(state({ aid: 2, iid: 26, status: -70402 }).value).toEqual({ value: 'UNREACHABLE' });
  });
});

describe('iOS 27 camera form', () => {
  // A UniFi Protect camera as the HAP-NodeJS 2.4 beta publishes it: Multi-Tier RTP Stream Management, no RTP Stream Management
  const camera = require('../../../test/cameraModernForm.test.json');
  const discover = (cameras) => {
    const context = { routines: false, speakers: [], deviceListHandling: 'none', deviceList: [], cameras };
    return new Homebridges(camera, context).toAlexa(context, null).event.payload.endpoints;
  };
  const summary = (endpoints) => endpoints
    .map(e => `${e.friendlyName} ${e.displayCategories.join('/')} ${e.capabilities.filter(c => c.interface !== 'Alexa').map(c => c.interface).join(',')}`).sort();

  test('with cameras on, is an Alexa camera streaming through its tiers, side controls hidden', () => {
    const endpoints = discover(true);
    expect(summary(endpoints)).toEqual([
      'Driveway CAMERA Alexa.RTCSessionController,Alexa.EndpointHealth',
    ]);
    const cookie = JSON.parse(endpoints.find(e => e.cookie.Camera).cookie.Camera);
    expect(cookie).toEqual(expect.objectContaining({ name: 'Driveway', form: 'tiers' }));
    ['setup', 'control', 'videoTiers', 'audioTiers', 'active'].forEach(key => expect(cookie[key]).toEqual(expect.any(Number)));
  });

  test('the cookie says the camera can be talked to only when it has a speaker', () => {
    const cookieOf = (devices) => {
      const context = { routines: false, speakers: [], deviceListHandling: 'none', deviceList: [], cameras: true };
      const endpoints = new Homebridges(devices, context).toAlexa(context, null).event.payload.endpoints;
      return JSON.parse(endpoints.find(e => e.cookie.Camera).cookie.Camera);
    };
    expect(cookieOf(camera).speaker).toBeUndefined();
    const talking = JSON.parse(JSON.stringify(camera));
    const accessories = talking[0].accessories.accessories || talking[0].accessories;
    accessories.find(a => a.services.some(s => s.type.startsWith('00008031'))).services.push({
      type: '00000113-0000-1000-8000-0026BB765291', iid: 9000,
      characteristics: [{ type: '0000011A-0000-1000-8000-0026BB765291', iid: 9001, value: 0, perms: ['pr', 'pw', 'ev'], format: 'bool', description: 'Mute' }]
    });
    expect(cookieOf(talking).speaker).toBe(true);
  });

  test('with cameras off, camera side services are dropped', () => {
    expect(summary(discover(false))).toEqual([
      'Driveway MOTION_SENSOR Alexa.MotionSensor',
    ]);
  });
});

describe('Camera speaker', () => {
  // The UniFi Protect camera fixture with a speaker service added, as doorbells and some cameras expose.
  const withSpeaker = (keepStream) => {
    const camera = JSON.parse(JSON.stringify(require('../../../test/cameraSideServices.test.json')));
    const accessories = camera[0].accessories.accessories || camera[0].accessories;
    const accessory = accessories.find(a => a.services.some(s => s.type.startsWith('00000112')));
    const microphone = accessory.services.find(s => s.type.startsWith('00000112'));
    accessory.services.push({
      type: '00000113-0000-1000-8000-0026BB765291',
      iid: 200,
      characteristics: microphone.characteristics.map((c, i) => ({ ...c, iid: 201 + i }))
    });
    if (!keepStream) {
      accessory.services = accessory.services.filter(s => !['00000110', '00008031'].includes(s.type.substring(0, 8)));
    }
    return camera;
  };
  const speakers = (camera, cameras) => {
    const context = { routines: false, speakers: [], deviceListHandling: 'none', deviceList: [], cameras };
    return new Homebridges(camera, context).toAlexa(context, null).event.payload.endpoints
      .filter(e => e.displayCategories.includes('SPEAKER'));
  };

  test('a camera speaker is dropped with cameras off', () => {
    expect(speakers(withSpeaker(true), false)).toHaveLength(0);
  });

  test('a camera speaker is dropped with cameras on', () => {
    expect(speakers(withSpeaker(true), true)).toHaveLength(0);
  });

  test('a speaker on an accessory without a camera stream is still exposed', () => {
    expect(speakers(withSpeaker(false), false)).toHaveLength(1);
  });
});
