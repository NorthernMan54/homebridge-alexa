const { EventEmitter } = require('events');
const alexaActions = require('./lib/alexaActions.js');

describe('plugin shutdown', () => {
  test('Homebridge\'s shutdown event ends every camera live view', () => {
    let Platform;
    require('./plugin.js')({ hap: { Service: {}, Characteristic: {} }, registerPlatform: (plugin, name, platform) => { Platform = platform; } });
    const api = Object.assign(new EventEmitter(), { serverVersion: 'test' });
    const log = Object.assign(() => { }, { info() { }, warn() { }, error() { } });
    const shutdownCameras = jest.spyOn(alexaActions, 'shutdownCameras').mockResolvedValue();

    new Platform(log, { platform: 'Alexa', cameras: true }, api);
    expect(shutdownCameras).not.toHaveBeenCalled();
    api.emit('shutdown');
    expect(shutdownCameras).toHaveBeenCalledTimes(1);
    shutdownCameras.mockRestore();
  });
});
