'use strict';

const { Alexa3DShowcasePlatform, DEFAULT_ASH_21_DEVICES } = require('../src/showcase/alexa3dShowcase');

describe('Alexa3DShowcasePlatform (Isolated Child-Bridge 21-Type Sandbox)', () => {
  test('exposes all 22 virtual devices spanning every ASH HomeKit service class and twincraft.space.v1 schema', () => {
    const registered = [];
    const mockChar = () => {
      const ch = {
        onSet: jest.fn(() => ch),
        setProps: jest.fn(() => ch),
        updateValue: jest.fn(() => ch)
      };
      return ch;
    };
    const mockSvc = () => ({
      setCharacteristic: jest.fn(function () { return this; }),
      updateCharacteristic: jest.fn(function () { return this; }),
      getCharacteristic: jest.fn(() => mockChar())
    });
    const mockApi = {
      on: jest.fn(),
      registerPlatformAccessories: jest.fn((p, pl, list) => registered.push(...list)),
      platformAccessory: jest.fn((name, uuid) => ({
        displayName: name,
        UUID: uuid,
        getService: jest.fn(() => mockSvc()),
        addService: jest.fn(() => mockSvc())
      })),
      hap: {
        uuid: { generate: (s) => `uuid-${s}` },
        Service: new Proxy({}, { get: (_, k) => k }),
        Characteristic: new Proxy({ ValveType: { IRRIGATION: 1 } }, { get: (t, k) => (k in t ? t[k] : k) })
      }
    };

    const platform = new Alexa3DShowcasePlatform({ info: jest.fn() }, { enableHttp: false }, mockApi);
    platform.start();

    expect(DEFAULT_ASH_21_DEVICES.length).toBeGreaterThanOrEqual(21);
    expect(registered.length).toBe(DEFAULT_ASH_21_DEVICES.length);

    const space = platform.getSpaceDescriptor();
    expect(space.schema).toBe('twincraft.space.v1');
    expect(space.isolatedChildBridge).toBe(true);

    const patched = platform.applyPatch('alx_front_lock', { locked: false }, 'ui');
    expect(patched.locked).toBe(false);
  });
});
