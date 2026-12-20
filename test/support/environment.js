// Jest can only require() an ES module on Node.js 24.9 and later, so on Node.js 22 it can't load
// @homebridge/camera-utils. A test environment runs outside Jest's module system, so it can give the tests the module
// as loaded by Node's own require(), which is how the plugin loads it when it runs.
const { TestEnvironment } = require('jest-environment-node');

module.exports = class extends TestEnvironment {
  async setup() {
    await super.setup();
    this.global.loadCameraUtils = () => require('@homebridge/camera-utils/webrtc');
  }
};
