/* global __dirname */
const fs = require('fs');
const path = require('path');

describe('lib/alexaActions', () => {
  describe('checkDeviceList', () => {
    // Helper to load the two functions from the source file without executing the whole module
    function loadCheckDeviceList() {
      const filePath = path.join(__dirname, 'alexaActions.js');
      const content = fs.readFileSync(filePath, 'utf8');

      // Extract verifyDeviceInList
      const verifyStart = content.indexOf('function verifyDeviceInList');
      const alexaNext = 'function alexaColorTemperatureController';
      const verifyEnd = content.indexOf(alexaNext, verifyStart);
      if (verifyStart === -1 || verifyEnd === -1) {
        throw new Error('Could not locate verifyDeviceInList in alexaActions.js');
      }
      const verifySource = content.substring(verifyStart, verifyEnd).trim();

      // Extract checkDeviceList which appears before verifyDeviceInList
      const checkStart = content.indexOf('function checkDeviceList');
      if (checkStart === -1) {
        throw new Error('Could not locate checkDeviceList in alexaActions.js');
      }
      const checkEnd = verifyStart; // up to verify function
      const checkSource = content.substring(checkStart, checkEnd).trim();

      // Build an isolated evaluator that returns the two functions
      const wrapper = `${verifySource}\n\n${checkSource}\n\nreturn { verifyDeviceInList, checkDeviceList };`;

      const fn = new Function(wrapper);
      return fn();
    }

    const log = () => Object.assign(jest.fn(), { error: jest.fn() });
    const names = (list) => list.map(x => x.friendlyName);
    const endpoints = [{ friendlyName: 'Lamp' }, { friendlyName: 'Desk Lamp' }, { friendlyName: 'Fan' }];

    test.each([
      ['allow', ['*Lamp', 'Fan'], ['Fan']],
      ['deny', ['*Lamp', 'Fan'], ['Lamp', 'Desk Lamp']],
      ['allow', ['(Lamp', 'Desk Lamp'], ['Desk Lamp']],
    ])('%s with an invalid pattern logs it and uses the other entries', (deviceListHandling, deviceList, expected) => {
      const { checkDeviceList } = loadCheckDeviceList();
      const ctx = { deviceList, deviceListHandling, log: log() };
      expect(names(checkDeviceList.call(ctx, endpoints))).toEqual(expected);
      expect(ctx.log.error).toHaveBeenCalledTimes(1);
      expect(ctx.log.error).toHaveBeenCalledWith(expect.stringContaining(`'${deviceList[0]}'`));
    });

    test('an invalid pattern still matches a device with exactly that name', () => {
      const { checkDeviceList } = loadCheckDeviceList();
      const ctx = { deviceList: ['Lamp (old'], deviceListHandling: 'allow', log: log() };
      expect(names(checkDeviceList.call(ctx, [{ friendlyName: 'Lamp (old' }, { friendlyName: 'Fan' }]))).toEqual(['Lamp (old']);
    });

    test.each([['allow', []], ['deny', ['Lamp', 'Desk Lamp', 'Fan']]])('%s ignores a blank entry instead of matching every device', (deviceListHandling, expected) => {
      const { checkDeviceList } = loadCheckDeviceList();
      const ctx = { deviceList: ['', '  '], deviceListHandling, log: log() };
      expect(names(checkDeviceList.call(ctx, endpoints))).toEqual(expected);
    });

    test('returns same endpoints when deviceList not configured', () => {
      const { checkDeviceList } = loadCheckDeviceList();
      const ctx = {}; // no deviceList
      const endpoints = [{ friendlyName: 'One' }, { friendlyName: 'Two' }];
      const result = checkDeviceList.call(ctx, endpoints);
      expect(result).toEqual(endpoints);
    });

    test('allow mode keeps only listed devices (exact match)', () => {
      const { checkDeviceList } = loadCheckDeviceList();
      const ctx = {
        deviceList: ['Lamp'],
        deviceListHandling: 'allow',
        log: () => { }
      };
      const endpoints = [{ friendlyName: 'Lamp' }, { friendlyName: 'Fan' }];
      const result = checkDeviceList.call(ctx, endpoints);
      expect(result).toEqual([{ friendlyName: 'Lamp' }]);
    });

    test('allow mode supports regex entries', () => {
      const { checkDeviceList } = loadCheckDeviceList();
      const ctx = {
        deviceList: ['^Lamp'],
        deviceListHandling: 'allow',
        log: () => { }
      };
      const endpoints = [{ friendlyName: 'Lamp 1' }, { friendlyName: 'Lamp 2' }, { friendlyName: 'Other' }];
      const result = checkDeviceList.call(ctx, endpoints);
      expect(result).toEqual([{ friendlyName: 'Lamp 1' }, { friendlyName: 'Lamp 2' }]);
    });

    test('deny mode removes listed devices', () => {
      const { checkDeviceList } = loadCheckDeviceList();
      const ctx = {
        deviceList: ['ExcludeMe'],
        deviceListHandling: 'deny',
        log: () => { }
      };
      const endpoints = [{ friendlyName: 'KeepMe' }, { friendlyName: 'ExcludeMe' }];
      const result = checkDeviceList.call(ctx, endpoints);
      expect(result).toEqual([{ friendlyName: 'KeepMe' }]);
    });
  });
});
const { alexaMessage, setHomebridge, destroy, alexaThermostatController } = require('./alexaActions.js');

jest.mock("hap-node-client", () => {
  // console.log('Mock - hap-node-client');
  return { HAPNodeJSClient: jest.fn() };
});

const HAPstatusByDeviceID = (deviceID, body, callback) => {
  // console.log('Mock - HAPstatusByDeviceID', deviceID, body, callback);
  switch (deviceID) {
    case "ColorController-1":  //"hue": {"aid": "1", "iid": "1"}, "saturation": {"aid": "1", "iid": "2"}, "brightness": {"aid": "1", "iid": "3"}}
      callback(null, { "characteristics": [{ "aid": 10, "iid": 10, "value": 0 }, { "aid": 10, "iid": 14, "value": 25 }, { "aid": 10, "iid": 15, "value": 35 }, { "aid": 10, "iid": 11, "value": 45 }] });
      break;
    case "TemperatureSensor-Ok":
      callback(null, { "characteristics": [{ "aid": 52, "iid": 12, "value": 2.5 }] });
      break;
    case "TemperatureSensor-NotResponding":
      callback(null, { "characteristics": [{ "aid": 52, "iid": 12, "status": -70402 }] });
      break;
    case "TemperatureSensor-NoDevice":
      callback(null, { "characteristics": [{ "aid": 52, "iid": 12, "status": -70410 }] });
      break;
    case "0E:53:9E:7C:32:AC": // Thermostat
      callback(null, {
        "characteristics": [
          { "aid": 61, "iid": 4, "value": 1 }, // PowerState
          { "aid": 61, "iid": 6, "value": 1 }, // ThermostatMode
          { "aid": 61, "iid": 7, "value": 20.0 }, // Temperature
          { "aid": 61, "iid": 8, "value": 18.0 }, // LowerSetpoint
          { "aid": 61, "iid": 9, "value": 22.0 } // UpperSetpoint
        ]
      });
      break;
    default:
      console.log('Missing Mock - HAPstatusByDeviceID', deviceID, body, callback);
      callback(null, { deviceID: "device123", status: "off" });
  }
}

const HAPcontrolByDeviceID = (deviceID, body, callback) => {
  // console.log('Mock - HAPstatusByDeviceID', deviceID, body, callback);
  switch (deviceID) {
    case "0E:53:9E:7C:32:AC": // Thermostat
    case "1C:22:3D:E3:CF:36": // Thermostat
      callback(null, null);
      break;
    default:
      console.log('Missing Mock - HAPcontrolByDeviceID', deviceID, body, callback);
      callback('Missing Mock - HAPcontrolByDeviceID', null);
  }
}

setHomebridge({
  HAPstatusByDeviceID: HAPstatusByDeviceID,
  HAPcontrolByDeviceID: HAPcontrolByDeviceID,
  destroy: jest.fn()
});

describe('ReportState', () => {

  const callback = jest.fn();

  describe('deviceCleanup: false', () => {
    const context = {
      deviceCleanup: false,
      log: jest.fn()
    };
    context.log.error = jest.fn();
    context.log.info = jest.fn();

    beforeEach(() => {
      callback.mockClear();
      context.log.mockClear();
      context.log.error.mockClear();
    });

    test('ColorController', async () => {

      alexaMessage.call(context, message1, callback);

      await sleep(500);
      // Add your assertions here to verify the behavior of the function
      expect(callback).toHaveBeenCalled();
      const response = callback.mock.calls[0][1].context.properties;
      // console.log(JSON.stringify(response, null, 2));
      expect(response[0].value).toBe(45);
      expect(response[0].name).toBe("powerLevel");
      // The light returned no color temperature, so none is reported
      expect(response.map(({ name }) => name)).not.toContain("colorTemperatureInKelvin");
      expect(response[1].value).toBe("OFF");
      expect(response[1].name).toBe("powerState");
      expect(response[2].name).toBe("color");
      expect(response[2].value.hue).toBe(25);
      expect(context.log).toHaveBeenCalledTimes(0);
      expect(context.log.error).toHaveBeenCalledTimes(0);
    }, 5000);

    test('TemperatureSensor - Ok', async () => {

      alexaMessage.call(context, message2, callback);

      await sleep(500);
      // Add your assertions here to verify the behavior of the function
      // console.log(JSON.stringify(callback.mock.calls[0][1], null, 2));
      expect(callback).toHaveBeenCalled();
      const response = callback.mock.calls[0][1];
      expect(response.context.properties[0].value.value).toBe(2.5);
      expect(response.context.properties[0].value.scale).toBe("CELSIUS");
      // ...
    }, 5000);

    test('TemperatureSensor - Not Responding', async () => {
      alexaMessage.call(context, message3, callback);

      await sleep(500);
      // Add your assertions here to verify the behavior of the function
      // console.log(JSON.stringify(callback.mock.calls[0][1], null, 2));
      expect(callback).toHaveBeenCalled();
      expect(context.log).toHaveBeenCalledTimes(0);
      expect(context.log.error).toHaveBeenCalledTimes(0);
      // expect(context.log.error).toHaveBeenCalledWith("Error: Device not responding, sending delete report", "Njk6NjI6Qjc6QUU6Mzg6RDQtRGVmYXVsdCBNb2RlbC1OUkNIS0IgLSBMYUNyb3NzZS1UWDE0MVctQmFja3lhcmQtMDAwMDAwOEEtMDAwMC0xMDAwLTgwMDAtMDAyNkJCNzY1Mjkx");
      const response = callback.mock.calls[0][1];
      expect(response.event.header.name).toBe('ErrorResponse');
      expect(response.event.payload.type).toBe('ENDPOINT_UNREACHABLE');
      // ...
    }, 5000);

    test('TemperatureSensor - No Device', async () => {
      alexaMessage.call(context, message3_1, callback);

      await sleep(500);
      // Add your assertions here to verify the behavior of the function
      // console.log(JSON.stringify(callback.mock.calls[0][1], null, 2));
      expect(callback).toHaveBeenCalled();
      expect(context.log).toHaveBeenCalledTimes(0);
      expect(context.log.error).toHaveBeenCalledTimes(0);
      // expect(context.log.error).toHaveBeenCalledWith("Error: Device not responding, sending delete report", "Njk6NjI6Qjc6QUU6Mzg6RDQtRGVmYXVsdCBNb2RlbC1OUkNIS0IgLSBMYUNyb3NzZS1UWDE0MVctQmFja3lhcmQtMDAwMDAwOEEtMDAwMC0xMDAwLTgwMDAtMDAyNkJCNzY1Mjkx");
      const response = callback.mock.calls[0][1];
      expect(response.event.header.name).toBe('ErrorResponse');
      expect(response.event.payload.type).toBe('ENDPOINT_UNREACHABLE');
      // ...
    }, 5000);


    test('should handle unknown directive', () => {
      alexaMessage.call(context, message4, callback);

      // Add your assertions here to verify the behavior of the function
      expect(callback).toHaveBeenCalled();
      // ...
    });
  });

  describe('deviceCleanup: true', () => {
    var context = {
      deviceCleanup: true,
      log: jest.fn()
    };

    context.log.error = jest.fn();
    context.log.info = jest.fn();

    beforeEach(() => {
      callback.mockClear();
      context.log.mockClear();
      context.log.error.mockClear();
    });

    test('ColorController', async () => {

      alexaMessage.call(context, message1, callback);

      await sleep(500);
      // Add your assertions here to verify the behavior of the function
      expect(callback).toHaveBeenCalled();
      const response = callback.mock.calls[0][1].context.properties;
      // console.log(JSON.stringify(response, null, 2));
      expect(response[0].value).toBe(45);
      expect(response[0].name).toBe("powerLevel");
      // The light returned no color temperature, so none is reported
      expect(response.map(({ name }) => name)).not.toContain("colorTemperatureInKelvin");
      expect(response[1].value).toBe("OFF");
      expect(response[1].name).toBe("powerState");
      expect(response[2].name).toBe("color");
      expect(response[2].value.hue).toBe(25);
      expect(context.log).toHaveBeenCalledTimes(0);
      expect(context.log.error).toHaveBeenCalledTimes(0);
    }, 5000);

    test('TemperatureSensor - Ok', async () => {

      alexaMessage.call(context, message2, callback);

      await sleep(500);
      // Add your assertions here to verify the behavior of the function
      // console.log(JSON.stringify(callback.mock.calls[0][1], null, 2));
      expect(callback).toHaveBeenCalled();
      const response = callback.mock.calls[0][1];
      expect(response.context.properties[0].value.value).toBe(2.5);
      expect(response.context.properties[0].value.scale).toBe("CELSIUS");
      expect(context.log).toHaveBeenCalledTimes(0);
      expect(context.log.error).toHaveBeenCalledTimes(0);
      // ...
    }, 5000);

    test('TemperatureSensor - Not Responding', async () => {
      alexaMessage.call(context, message3, callback);

      await sleep(500);
      // Add your assertions here to verify the behavior of the function
      // console.log(JSON.stringify(callback.mock.calls[0][1], null, 2));
      expect(callback).toHaveBeenCalled();
      expect(context.log).toHaveBeenCalledTimes(0);
      expect(context.log.error).toHaveBeenCalledTimes(0);
      // expect(context.log.error).toHaveBeenCalledWith("Error: Device not responding, sending delete report", "Njk6NjI6Qjc6QUU6Mzg6RDQtRGVmYXVsdCBNb2RlbC1OUkNIS0IgLSBMYUNyb3NzZS1UWDE0MVctQmFja3lhcmQtMDAwMDAwOEEtMDAwMC0xMDAwLTgwMDAtMDAyNkJCNzY1Mjkx");
      const response = callback.mock.calls[0][1];
      expect(response.event.header.name).toBe('ErrorResponse');
      expect(response.event.payload.type).toBe('ENDPOINT_UNREACHABLE');
      // ...
    }, 5000);

    test('TemperatureSensor - No Device', async () => {
      alexaMessage.call(context, message3_1, callback);

      await sleep(500);
      // Add your assertions here to verify the behavior of the function
      // console.log(JSON.stringify(callback.mock.calls[0][1], null, 2));
      expect(callback).toHaveBeenCalled();
      expect(context.log).toHaveBeenCalledTimes(0);
      // No discovery has run in this suite, so no delete report is scheduled (see reportDeviceError tests below)
      expect(context.log.error).toHaveBeenCalledTimes(0);
      const response = callback.mock.calls[0][1];
      expect(response.event.header.name).toBe('ErrorResponse');
      expect(response.event.payload.type).toBe('ENDPOINT_UNREACHABLE');
      // ...
    }, 5000);

    test('should handle unknown directive', () => {
      alexaMessage.call(context, message4, callback);

      // Add your assertions here to verify the behavior of the function
      expect(callback).toHaveBeenCalled();
      // ...
    });
  });



  afterAll(() => {
    destroy();
  });
});

describe('Controller', () => {
  const callback = jest.fn();
  describe('alexaThermostatController', () => {
    describe('SetTargetTemperature', () => {
      const context = {
        deviceCleanup: false,
        log: jest.fn()
      };
      context.log.error = jest.fn();
      context.log.info = jest.fn();
      context.log.warn = jest.fn();

      beforeEach(() => {
        callback.mockClear();
        context.log.mockClear();
        context.log.error.mockClear();
        context.log.warn.mockClear();
      });
      test('targetSetpoint - Upper and Lower', async () => {
        alexaThermostatController.call(context, thermostatSetDual, callback);

        await sleep(500);
        // Add your assertions here to verify the behavior of the function
        expect(context.log).toHaveBeenCalledTimes(1);
        expect(context.log).toHaveBeenCalledWith('Alexa.ThermostatController', 'SetTargetTemperature-Heat', '0E:53:9E:7C:32:AC', 'Q0M6MjI6M0Q6RTM6Q0Y6MzMtaG9tZWJyaWRnZS1TaWduaWZ5IE5ldGhlcmxhbmRzIEIuVi4tQWxpY2XigJlzIExpZ2h0LTAwMDAwMDQzLTAwMDAtMTAwMC04MDAwLTAwMjZCQjc2NTI5MQ==', '');
        expect(context.log.error).toHaveBeenCalledTimes(0);
        expect(context.log.warn).toHaveBeenCalledTimes(0);
        expect(callback).toHaveBeenCalled();
        const response = callback.mock.calls[0][1].context.properties;
        //expect(response[0].value).toBe(45);
        expect(response[0].name).toBe("targetSetpoint");
      });

      test('targetSetpoint - Single', async () => {
        alexaThermostatController.call(context, thermostatSetSingle, callback);

        await sleep(500);
        // Add your assertions here to verify the behavior of the function
        expect(context.log).toHaveBeenCalledTimes(1);
        expect(context.log).toHaveBeenCalledWith('Alexa.ThermostatController', 'SetTargetTemperature', '1C:22:3D:E3:CF:36', 'Q0M6MjI6M0Q6RTM6Q0Y6MzMtaG9tZWJyaWRnZS1TaWduaWZ5IE5ldGhlcmxhbmRzIEIuVi4tQWxpY2XigJlzIExpZ2h0LTAwMDAwMDQzLTAwMDAtMTAwMC04MDAwLTAwMjZCQjc2NTI5MQ==', '');
        expect(context.log.error).toHaveBeenCalledTimes(0);
        expect(context.log.warn).toHaveBeenCalledTimes(0);
        expect(callback).toHaveBeenCalled();
        const response = callback.mock.calls[0][1].context.properties;
        //expect(response[0].value).toBe(45);
        expect(response[0].name).toBe("targetSetpoint");
      });
    });
  });
  afterAll(() => {
    destroy();
  });
});


async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}


const message1 = {
  "directive": {
    "header": { "namespace": "Alexa", "name": "ReportState", "payloadVersion": "3", "messageId": "bbca65f0-183f-4bc9-9c3f-277e963106aa", "correlationToken": "AAAAAAAAAABr5SUHNe8BBkCT1sRvubl2AAIAAAAAAAB90j2CBpD9gvkdeRQB7XdUryxMTIusyHgcdCdx3swJ17yGKRsJsZi4Lx+VxDYBxWrXR8/zNW1axGXiPFGPIMZW9UQCfboB6lvDU8Gwfjxu/BruHTKTjbtLB/OLFc9i+XdGjT5g4NaFSqz8jLNTiHt/gjpEPRhf4nQTLLnqlrAQ/UBqEro+qCrD13Z741DG9qRiMjt9Ell8MfIWF/tMI8nAo5Tl/RN7Vgjq5rfF162bXWWbwiEm+NALzW0rh6SqTG1zv7CEczLKBh3HYIDaAo7W11Gbr8yMayElieKtzuB6rll3s9hJxRID6EY/7Qk4U8F4qflv+ZnpUS78HKkwaqlJOaKbiiRcJ01kM+QxhXD/uTuNYoSHfMoI2cJPJKy7s0QkazZtYQhfrXIm2zWVUX6BbpQOLA6PghDrI0+E37xGpibNwiteLYKgMPySOnJQ819yNjninJfTlKZYeDs3X1nybUysNezzpz+KyQmTlzGj31FV/G+nBzaqcSIfQu9OytV7Oo0midw0Jed3qT9UUO2hzNTM3VyUOupZT0N/h8WkQZQyu8yIy6KWXrEDgW+7LphqlEJ858R8u8fod0Hy75kvm578st9nEF3BhwLQSTq/thXLa0rA/S7w+iOZxg8slHKoUrl+VJyg4CwAnEF92LvTDDIYRY3jtI5QtBCPzA0uGg==" }, "endpoint": {
      "endpointId": "Q0M6MjI6M0Q6RTM6Q0Y6MzMtaG9tZWJyaWRnZS1TaWduaWZ5IE5ldGhlcmxhbmRzIEIuVi4tQWxpY2XigJlzIExpZ2h0LTAwMDAwMDQzLTAwMDAtMTAwMC04MDAwLTAwMjZCQjc2NTI5MQ==",
      "cookie": {
        "TurnOn": "{\"deviceID\":\"ColorController-1\",\"aid\":10,\"iid\":10,\"value\":1}",
        "AdjustPowerLevel": "{\"deviceID\":\"ColorController-1\",\"aid\":10,\"iid\":11}",
        "ReportState": "[{\"interface\":\"Alexa.PowerLevelController\",\"deviceID\":\"ColorController-1\",\"aid\":10,\"iid\":11},{\"interface\":\"Alexa.ColorTemperatureController\",\"deviceID\":\"ColorController-1\",\"aid\":10,\"iid\":13},{\"interface\":\"Alexa.PowerController\",\"deviceID\":\"ColorController-1\",\"aid\":10,\"iid\":10},{\"interface\":\"Alexa.ColorController\",\"deviceID\":\"ColorController-1\",\"hue\":{\"aid\":10,\"iid\":14},\"saturation\":{\"aid\":10,\"iid\":15},\"brightness\":{\"aid\":10,\"iid\":11},\"on\":{\"aid\":10,\"iid\":10}}]",
        "SetColorTemperature": "{\"deviceID\":\"ColorController-1\",\"aid\":10,\"iid\":13}",
        "BrightnessTurnOn": "true",
        "DecreaseColorTemperature": "{\"deviceID\":\"ColorController-1\",\"aid\":10,\"iid\":13}",
        "SetPowerLevel": "{\"deviceID\":\"ColorController-1\",\"aid\":10,\"iid\":11}",
        "SetColor": "{\"deviceID\":\"ColorController-1\",\"hue\":{\"aid\":10,\"iid\":14},\"saturation\":{\"aid\":10,\"iid\":15},\"brightness\":{\"aid\":10,\"iid\":11},\"on\":{\"aid\":10,\"iid\":10}}",
        "IncreaseColorTemperature": "{\"deviceID\":\"ColorController-1\",\"aid\":10,\"iid\":13}",
        "TurnOff": "{\"deviceID\":\"ColorController-1\",\"aid\":10,\"iid\":10,\"value\":0}"
      }
    }, "payload": {}
  }
};

const message2 = { "directive": { "header": { "namespace": "Alexa", "name": "ReportState", "payloadVersion": "3", "messageId": "1cb7b217-3c2d-40e3-ab3d-fb66fb8bca2f", "correlationToken": "AAAAAAAAAAD9h7NYdun8GkFXkq4RJRZvAAIAAAAAAADHILDp6OTWHFoOX24pkmhvbtYnQ8g2cZAZwwHKZaR7/SF/tatX8I5tEBULWfoqY9WqeLu/WmF2n2mq4RFpbVg6yRZMPdeRbllXqMsG+tSGiiVmdyYT7BP32HlAELpOwtSXbnxNqGomxV7dqfZO2HYAj6qXSLUbnXYmSO7pDiMqT/PUbPSO+1MhcjYSF1UGV11JFihHGNuUyd0VN/bUoW46YWbxzB/zYPk+RUqA1uOfUzVWso8NuDNsE2BWFe4xO1thtJCOQjS9Wo5VA0avOeLO48aMNQ4Awby4aJWW+WzT+qp3v5xqQMwa3m0r8b89CTT2L4LcSD+A5JGE5nwppZyXjFeqgX5W1bY41z6cwjL6U+nW9xhQUzMXDDZ0/nD6bw77+oYQBkes2eexQbUgcl3cjw5OrmdbseOcyo4THzNRfuhZbebMQ/jTEameb/GnFWHoXdmpmR8Md5sEaDXv3X6Qfi2oCw7OXzuCBTHngGf82xw6wQd6ETymES0mZdsvwHTL3HUQBhR6xrAcg4MBPYuGSgVSiAAtresmexfxCDvYIcFf1o6c78w+o3c+w4Cprg6sU+OeF16ouuAjhs3qbX+sgmV9W9tWBPGirQA1WXvePz3LP8SPyjj0BAQ9nnr0tJ59jMtSaRwu6FFnwheVSAyZihggIVTD1pQ+nusFrJkahA==" }, "endpoint": { "endpointId": "Njk6NjI6Qjc6QUU6Mzg6RDQtRGVmYXVsdCBNb2RlbC1OUkNIS0IgLSBMYUNyb3NzZS1UWDE0MVctQmFja3lhcmQtMDAwMDAwOEEtMDAwMC0xMDAwLTgwMDAtMDAyNkJCNzY1Mjkx", "cookie": { "ReportState": "[{\"interface\":\"Alexa.TemperatureSensor\",\"deviceID\":\"TemperatureSensor-Ok\",\"aid\":52,\"iid\":12}]" } }, "payload": {} } };

const message3 = { "directive": { "header": { "namespace": "Alexa", "name": "ReportState", "payloadVersion": "3", "messageId": "1cb7b217-3c2d-40e3-ab3d-fb66fb8bca2f", "correlationToken": "AAAAAAAAAAD9h7NYdun8GkFXkq4RJRZvAAIAAAAAAADHILDp6OTWHFoOX24pkmhvbtYnQ8g2cZAZwwHKZaR7/SF/tatX8I5tEBULWfoqY9WqeLu/WmF2n2mq4RFpbVg6yRZMPdeRbllXqMsG+tSGiiVmdyYT7BP32HlAELpOwtSXbnxNqGomxV7dqfZO2HYAj6qXSLUbnXYmSO7pDiMqT/PUbPSO+1MhcjYSF1UGV11JFihHGNuUyd0VN/bUoW46YWbxzB/zYPk+RUqA1uOfUzVWso8NuDNsE2BWFe4xO1thtJCOQjS9Wo5VA0avOeLO48aMNQ4Awby4aJWW+WzT+qp3v5xqQMwa3m0r8b89CTT2L4LcSD+A5JGE5nwppZyXjFeqgX5W1bY41z6cwjL6U+nW9xhQUzMXDDZ0/nD6bw77+oYQBkes2eexQbUgcl3cjw5OrmdbseOcyo4THzNRfuhZbebMQ/jTEameb/GnFWHoXdmpmR8Md5sEaDXv3X6Qfi2oCw7OXzuCBTHngGf82xw6wQd6ETymES0mZdsvwHTL3HUQBhR6xrAcg4MBPYuGSgVSiAAtresmexfxCDvYIcFf1o6c78w+o3c+w4Cprg6sU+OeF16ouuAjhs3qbX+sgmV9W9tWBPGirQA1WXvePz3LP8SPyjj0BAQ9nnr0tJ59jMtSaRwu6FFnwheVSAyZihggIVTD1pQ+nusFrJkahA==" }, "endpoint": { "endpointId": "Njk6NjI6Qjc6QUU6Mzg6RDQtRGVmYXVsdCBNb2RlbC1OUkNIS0IgLSBMYUNyb3NzZS1UWDE0MVctQmFja3lhcmQtMDAwMDAwOEEtMDAwMC0xMDAwLTgwMDAtMDAyNkJCNzY1Mjkx", "cookie": { "ReportState": "[{\"interface\":\"Alexa.TemperatureSensor\",\"deviceID\":\"TemperatureSensor-NotResponding\",\"aid\":52,\"iid\":12}]" } }, "payload": {} } };

const message3_1 = { "directive": { "header": { "namespace": "Alexa", "name": "ReportState", "payloadVersion": "3", "messageId": "1cb7b217-3c2d-40e3-ab3d-fb66fb8bca2f", "correlationToken": "AAAAAAAAAAD9h7NYdun8GkFXkq4RJRZvAAIAAAAAAADHILDp6OTWHFoOX24pkmhvbtYnQ8g2cZAZwwHKZaR7/SF/tatX8I5tEBULWfoqY9WqeLu/WmF2n2mq4RFpbVg6yRZMPdeRbllXqMsG+tSGiiVmdyYT7BP32HlAELpOwtSXbnxNqGomxV7dqfZO2HYAj6qXSLUbnXYmSO7pDiMqT/PUbPSO+1MhcjYSF1UGV11JFihHGNuUyd0VN/bUoW46YWbxzB/zYPk+RUqA1uOfUzVWso8NuDNsE2BWFe4xO1thtJCOQjS9Wo5VA0avOeLO48aMNQ4Awby4aJWW+WzT+qp3v5xqQMwa3m0r8b89CTT2L4LcSD+A5JGE5nwppZyXjFeqgX5W1bY41z6cwjL6U+nW9xhQUzMXDDZ0/nD6bw77+oYQBkes2eexQbUgcl3cjw5OrmdbseOcyo4THzNRfuhZbebMQ/jTEameb/GnFWHoXdmpmR8Md5sEaDXv3X6Qfi2oCw7OXzuCBTHngGf82xw6wQd6ETymES0mZdsvwHTL3HUQBhR6xrAcg4MBPYuGSgVSiAAtresmexfxCDvYIcFf1o6c78w+o3c+w4Cprg6sU+OeF16ouuAjhs3qbX+sgmV9W9tWBPGirQA1WXvePz3LP8SPyjj0BAQ9nnr0tJ59jMtSaRwu6FFnwheVSAyZihggIVTD1pQ+nusFrJkahA==" }, "endpoint": { "endpointId": "Njk6NjI6Qjc6QUU6Mzg6RDQtRGVmYXVsdCBNb2RlbC1OUkNIS0IgLSBMYUNyb3NzZS1UWDE0MVctQmFja3lhcmQtMDAwMDAwOEEtMDAwMC0xMDAwLTgwMDAtMDAyNkJCNzY1Mjkx", "cookie": { "ReportState": "[{\"interface\":\"Alexa.TemperatureSensor\",\"deviceID\":\"TemperatureSensor-NoDevice\",\"aid\":52,\"iid\":12}]" } }, "payload": {} } };

const message4 = {
  directive: {
    header: {
      name: 'Unknown'
    },
    endpoint: {
      cookie: {
        reportstate: '[{"deviceID": "1", "interface": "Alexa.ColorController", "hue": {"aid": "1", "iid": "1"}, "saturation": {"aid": "1", "iid": "2"}, "brightness": {"aid": "1", "iid": "3"}}]'
      }
    }
  }
};

const thermostatSetDual = {
  directive: {
    header: {
      namespace: "Alexa.ThermostatController",
      "name": "SetTargetTemperature", "payloadVersion": "3", "messageId": "bbca65f0-183f-4bc9-9c3f-277e963106aa", "correlationToken": "AAAAAAAAAABr5SUHNe8BBkCT1sRvubl2AAIAAAAAAAB90j2CBpD9gvkdeRQB7XdUryxMTIusyHgcdCdx3swJ17yGKRsJsZi4Lx+VxDYBxWrXR8/zNW1axGXiPFGPIMZW9UQCfboB6lvDU8Gwfjxu/BruHTKTjbtLB/OLFc9i+XdGjT5g4NaFSqz8jLNTiHt/gjpEPRhf4nQTLLnqlrAQ/UBqEro+qCrD13Z741DG9qRiMjt9Ell8MfIWF/tMI8nAo5Tl/RN7Vgjq5rfF162bXWWbwiEm+NALzW0rh6SqTG1zv7CEczLKBh3HYIDaAo7W11Gbr8yMayElieKtzuB6rll3s9hJxRID6EY/7Qk4U8F4qflv+ZnpUS78HKkwaqlJOaKbiiRcJ01kM+QxhXD/uTuNYoSHfMoI2cJPJKy7s0QkazZtYQhfrXIm2zWVUX6BbpQOLA6PghDrI0+E37xGpibNwiteLYKgMPySOnJQ819yNjninJfTlKZYeDs3X1nybUysNezzpz+KyQmTlzGj31FV/G+nBzaqcSIfQu9OytV7Oo0midw0Jed3qT9UUO2hzNTM3VyUOupZT0N/h8WkQZQyu8yIy6KWXrEDgW+7LphqlEJ858R8u8fod0Hy75kvm578st9nEF3BhwLQSTq/thXLa0rA/S7w+iOZxg8slHKoUrl+VJyg4CwAnEF92LvTDDIYRY3jtI5QtBCPzA0uGg=="
    },
    "endpoint": {
      "endpointId": "Q0M6MjI6M0Q6RTM6Q0Y6MzMtaG9tZWJyaWRnZS1TaWduaWZ5IE5ldGhlcmxhbmRzIEIuVi4tQWxpY2XigJlzIExpZ2h0LTAwMDAwMDQzLTAwMDAtMTAwMC04MDAwLTAwMjZCQjc2NTI5MQ==",
      "cookie": {
        thermostatModeCOOL: '{"deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":6,"value":2}',
        TurnOn: '{"deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":4,"value":1}',
        upperSetpoint: '{"deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":9}',
        ReportState: '[{"interface":"Alexa.PowerController","deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":4},{"interface":"Alexa.ThermostatControllerthermostatMode","deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":6},{"interface":"Alexa.TemperatureSensor","deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":7},{"interface":"Alexa.ThermostatControllerlowerSetpoint","deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":8},{"interface":"Alexa.ThermostatControllerupperSetpoint","deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":9}]',
        thermostatModeOFF: '{"deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":6,"value":0}',
        lowerSetpoint: '{"deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":8}',
        thermostatMode: '{"deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":6}',
        thermostatModeAUTO: '{"deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":6,"value":3}',
        TurnOff: '{"deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":4,"value":0}',
        thermostatModeHEAT: '{"deviceID":"0E:53:9E:7C:32:AC","aid":61,"iid":6,"value":1}'
      }
    },
    payload: {
      targetSetpoint: {
        "value": 20.0,
        "scale": "CELSIUS"
      }
    }
  }
};

const thermostatSetSingle = {
  directive: {
    header: {
      namespace: "Alexa.ThermostatController",
      "name": "SetTargetTemperature", "payloadVersion": "3", "messageId": "bbca65f0-183f-4bc9-9c3f-277e963106aa", "correlationToken": "AAAAAAAAAABr5SUHNe8BBkCT1sRvubl2AAIAAAAAAAB90j2CBpD9gvkdeRQB7XdUryxMTIusyHgcdCdx3swJ17yGKRsJsZi4Lx+VxDYBxWrXR8/zNW1axGXiPFGPIMZW9UQCfboB6lvDU8Gwfjxu/BruHTKTjbtLB/OLFc9i+XdGjT5g4NaFSqz8jLNTiHt/gjpEPRhf4nQTLLnqlrAQ/UBqEro+qCrD13Z741DG9qRiMjt9Ell8MfIWF/tMI8nAo5Tl/RN7Vgjq5rfF162bXWWbwiEm+NALzW0rh6SqTG1zv7CEczLKBh3HYIDaAo7W11Gbr8yMayElieKtzuB6rll3s9hJxRID6EY/7Qk4U8F4qflv+ZnpUS78HKkwaqlJOaKbiiRcJ01kM+QxhXD/uTuNYoSHfMoI2cJPJKy7s0QkazZtYQhfrXIm2zWVUX6BbpQOLA6PghDrI0+E37xGpibNwiteLYKgMPySOnJQ819yNjninJfTlKZYeDs3X1nybUysNezzpz+KyQmTlzGj31FV/G+nBzaqcSIfQu9OytV7Oo0midw0Jed3qT9UUO2hzNTM3VyUOupZT0N/h8WkQZQyu8yIy6KWXrEDgW+7LphqlEJ858R8u8fod0Hy75kvm578st9nEF3BhwLQSTq/thXLa0rA/S7w+iOZxg8slHKoUrl+VJyg4CwAnEF92LvTDDIYRY3jtI5QtBCPzA0uGg=="
    },
    "endpoint": {
      "endpointId": "Q0M6MjI6M0Q6RTM6Q0Y6MzMtaG9tZWJyaWRnZS1TaWduaWZ5IE5ldGhlcmxhbmRzIEIuVi4tQWxpY2XigJlzIExpZ2h0LTAwMDAwMDQzLTAwMDAtMTAwMC04MDAwLTAwMjZCQjc2NTI5MQ==",
      "cookie": {
        "TurnOff": "{\"deviceID\":\"1C:22:3D:E3:CF:36\",\"aid\":6,\"iid\":10,\"value\":0}",
        "thermostatMode": "{\"deviceID\":\"1C:22:3D:E3:CF:36\",\"aid\":6,\"iid\":10}",
        "thermostatModeOFF": "{\"deviceID\":\"1C:22:3D:E3:CF:36\",\"aid\":6,\"iid\":10,\"value\":0}",
        "thermostatModeHEAT": "{\"deviceID\":\"1C:22:3D:E3:CF:36\",\"aid\":6,\"iid\":10,\"value\":1}",
        "thermostatModeCOOL": "{\"deviceID\":\"1C:22:3D:E3:CF:36\",\"aid\":6,\"iid\":10,\"value\":2}",
        "thermostatModeAUTO": "{\"deviceID\":\"1C:22:3D:E3:CF:36\",\"aid\":6,\"iid\":10,\"value\":3}",
        "targetSetpoint": "{\"deviceID\":\"1C:22:3D:E3:CF:36\",\"aid\":6,\"iid\":12}",
        "ReportState": "[{\"interface\":\"Alexa.ThermostatControllerthermostatMode\",\"deviceID\":\"1C:22:3D:E3:CF:36\",\"aid\":6,\"iid\":10},{\"interface\":\"Alexa.TemperatureSensor\",\"deviceID\":\"1C:22:3D:E3:CF:36\",\"aid\":6,\"iid\":11},{\"interface\":\"Alexa.ThermostatControllertargetSetpoint\",\"deviceID\":\"1C:22:3D:E3:CF:36\",\"aid\":6,\"iid\":12}]"
      }
    },
    payload: {
      targetSetpoint: {
        "value": 20.0,
        "scale": "CELSIUS"
      }
    }
  }
};
describe('Adjust directives read the current value first', () => {
  const cookie = JSON.stringify({ deviceID: 'AA:BB', aid: 1, iid: 2 });
  const cases = [
    ['alexaPowerLevelController', 'AdjustPowerLevel', 'Alexa.PowerLevelController', { powerLevelDelta: 10 }, 60],
    ['alexaRangeController', 'AdjustRangeValue', 'Alexa.RangeController', { rangeValueDelta: 10 }, 60],
    ['alexaColorTemperatureController', 'IncreaseColorTemperature', 'Alexa.ColorTemperatureController', {}, 140],
    ['alexaColorTemperatureController', 'DecreaseColorTemperature', 'Alexa.ColorTemperatureController', {}, 140],
    ['alexaSpeaker', 'AdjustVolume', 'Alexa.Speaker', { volume: 10 }, 60]
  ];
  const context = { log: Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn() }) };
  let control;

  function send(controller, name, namespace, payload, statusReply) {
    control = jest.fn((deviceID, body, callback) => callback(null, null));
    setHomebridge({
      HAPstatusByDeviceID: (deviceID, body, callback) => callback(...statusReply),
      HAPcontrolByDeviceID: control,
      destroy: jest.fn()
    });
    const message = {
      directive: {
        header: { name, namespace, messageId: 'message', correlationToken: 'token' },
        endpoint: { endpointId: 'endpoint', cookie: { [name]: cookie } },
        payload
      }
    };
    const callback = jest.fn();
    require('./alexaActions.js')[controller].call(context, message, callback);
    expect(callback).toHaveBeenCalledTimes(1);
    return callback.mock.calls[0];
  }

  afterAll(() => {
    setHomebridge({ HAPstatusByDeviceID, HAPcontrolByDeviceID, destroy: jest.fn() });
  });

  describe.each(cases)('%s %s', (controller, name, namespace, payload, expected) => {
    test.each([
      ['Homebridge is unreachable', [new Error('connect ECONNREFUSED')], 'connect ECONNREFUSED'],
      ['the device is not responding', [null, { characteristics: [{ aid: 1, iid: 2, status: -70402 }] }], 'Homebridge Error: -70402'],
      ['the reply has no characteristics', [null, {}], 'Homebridge Error: no value returned']
    ])('reports an error and changes nothing when %s', (_reason, statusReply, errorMessage) => {
      const [err, response] = send(controller, name, namespace, payload, statusReply);

      expect(err.message).toBe(errorMessage);
      expect(response.event.header.name).toBe('ErrorResponse');
      expect(response.event.header.correlationToken).toBe('token');
      expect(response.event.payload).toEqual({ type: 'ENDPOINT_UNREACHABLE', message: errorMessage });
      expect(control).not.toHaveBeenCalled();
    });

    test('sets the adjusted value', () => {
      const [err, response] = send(controller, name, namespace, payload, [null, { characteristics: [{ aid: 1, iid: 2, value: 50 }] }]);

      expect(err).toBeNull();
      expect(response.event.header.name).toBe('Response');
      expect(JSON.parse(control.mock.calls[0][1]).characteristics[0]).toEqual({ aid: 1, iid: 2, value: expected });
    });
  });
});

describe('Devices from discovery to state', () => {
  const { Homebridges } = require('./parse/Homebridges.js');
  const log = Object.assign(jest.fn(), { error: jest.fn(), warn: jest.fn() });
  let nextIid;

  beforeEach(() => {
    nextIid = 1;
  });

  afterAll(() => {
    setHomebridge({ HAPstatusByDeviceID, HAPcontrolByDeviceID, destroy: jest.fn() });
  });

  const uuid = type => type.padStart(8, '0') + '-0000-1000-8000-0026BB765291';
  const characteristic = (type, description, value) => ({ type: uuid(type), iid: nextIid++, description, value, perms: ['pr', 'pw', 'ev'] });
  const service = (type, ...characteristics) => ({ type: uuid(type), iid: nextIid++, characteristics });
  const name = value => characteristic('23', 'Name', value);
  const accessory = (aid, title, ...services) => ({
    aid,
    services: [service('3E', name(title), characteristic('20', 'Manufacturer', 'Test')), ...services]
  });

  function discover(accessories, options = {}) {
    const context = { log, ...options };
    return new Homebridges([{
      deviceID: 'AA:BB',
      instance: { txt: { md: 'Homebridge', id: 'AA:BB' } },
      accessories: { accessories }
    }], context).toAlexa(context, null).event.payload.endpoints;
  }

  // Answers status requests with the accessories' own characteristic values
  async function reportState(endpoint, accessories) {
    const values = {};
    accessories.forEach(({ aid, services }) => services.forEach(({ characteristics }) => characteristics.forEach(({ iid, value }) => {
      values[aid + '.' + iid] = { aid, iid, value };
    })));
    setHomebridge({
      HAPstatusByDeviceID: (deviceID, body, callback) => callback(null, {
        characteristics: body.replace('?id=', '').split(',').map(id => values[id])
      }),
      destroy: jest.fn()
    });
    const response = await new Promise(resolve => alexaMessage.call({ log }, {
      directive: {
        header: { name: 'ReportState', namespace: 'Alexa', messageId: 'message', correlationToken: 'token' },
        endpoint: { endpointId: endpoint.endpointId, cookie: endpoint.cookie },
        payload: {}
      }
    }, (err, result) => resolve(result)));
    return Object.fromEntries(response.context.properties.map(property => [property.namespace, property.value]));
  }

  describe('Garage door', () => {
    const garage = (current, target) => [accessory(2, 'Garage', service('41',
      name('Garage'), characteristic('0E', 'Current Door State', current), characteristic('32', 'Target Door State', target)))];

    // CurrentDoorState: 0 open, 1 closed, 2 opening, 3 closing, 4 stopped. TargetDoorState: 0 open, 1 closed
    test.each([
      ['open', 0, 0, 'DETECTED', 'ON', 'Position.Up'],
      ['closed', 1, 1, 'NOT_DETECTED', 'OFF', 'Position.Down'],
      ['opening', 2, 0, 'DETECTED', 'ON', 'Position.Up'],
      ['closing', 3, 1, 'DETECTED', 'OFF', 'Position.Down'],
      ['stopped', 4, 0, 'DETECTED', 'ON', 'Position.Up']
    ])('%s', async (_state, current, target, contact, power, mode) => {
      const accessories = garage(current, target);
      const [plain] = discover(accessories);
      expect(await reportState(plain, accessories)).toMatchObject({ 'Alexa.ContactSensor': contact, 'Alexa.PowerController': power });

      const [withDoor] = discover(accessories, { door: true });
      expect(await reportState(withDoor, accessories)).toMatchObject({ 'Alexa.ContactSensor': contact, 'Alexa.ModeController': mode });
    });

    test.each([[0, 'NOT_DETECTED'], [1, 'DETECTED']])('does not change a contact sensor reporting %s', async (value, expected) => {
      const accessories = [accessory(3, 'Window', service('80', name('Window'), characteristic('6A', 'Contact Sensor State', value)))];
      const [endpoint] = discover(accessories);
      expect(await reportState(endpoint, accessories)).toMatchObject({ 'Alexa.ContactSensor': expected });
    });

    test.each([[0, 'OFF'], [1, 'ON']])('does not change a switch reporting %s', async (value, expected) => {
      const accessories = [accessory(4, 'Plug', service('49', name('Plug'), characteristic('25', 'On', value)))];
      const [endpoint] = discover(accessories);
      expect(await reportState(endpoint, accessories)).toMatchObject({ 'Alexa.PowerController': expected });
    });
  });

  describe('Television inputs', () => {
    const input = (title, identifier) => service('D9', name(title), characteristic('E3', 'Configured Name', title),
      ...(identifier === undefined ? [] : [characteristic('E6', 'Identifier', identifier)]));
    const television = (...inputs) => accessory(2, 'TV', service('D8',
      name('TV'), characteristic('B0', 'Active', 1), characteristic('E7', 'Active Identifier', 1)), ...inputs);
    const lamp = () => accessory(3, 'Lamp', service('43', name('Lamp'), characteristic('25', 'On', 1)));
    const inputNames = endpoint => endpoint.capabilities.find(item => item.interface === 'Alexa.InputController')?.inputs.map(item => item.name);

    test('an input without an Identifier is left out, and everything else is discovered', () => {
      const endpoints = discover([television(input('HDMI 1', 1), input('HDMI 2')), lamp()]);
      expect(endpoints.map(endpoint => endpoint.friendlyName).sort()).toEqual(['Lamp', 'TV']);
      expect(inputNames(endpoints.find(endpoint => endpoint.friendlyName === 'TV'))).toEqual(['HDMI 1']);
    });

    test('a television with no usable inputs is still discovered', () => {
      const endpoints = discover([television(input('HDMI 1')), lamp()]);
      expect(endpoints.map(endpoint => endpoint.friendlyName).sort()).toEqual(['Lamp', 'TV']);
      expect(inputNames(endpoints.find(endpoint => endpoint.friendlyName === 'TV'))).toBeUndefined();
    });
  });

  // Alexa: increase is cooler ( higher Kelvin ), so a lower mired value
  test.each([
    ['IncreaseColorTemperature', 210, 4762],
    ['DecreaseColorTemperature', 290, 3448]
  ])('%s from 250 mired', (directive, mired, kelvin) => {
    const control = jest.fn((deviceID, body, callback) => callback(null, null));
    setHomebridge({
      HAPstatusByDeviceID: (deviceID, body, callback) => callback(null, { characteristics: [{ aid: 1, iid: 2, value: 250 }] }),
      HAPcontrolByDeviceID: control,
      destroy: jest.fn()
    });
    const callback = jest.fn();
    require('./alexaActions.js').alexaColorTemperatureController.call({ log }, {
      directive: {
        header: { name: directive, namespace: 'Alexa.ColorTemperatureController', messageId: 'message', correlationToken: 'token' },
        endpoint: { endpointId: 'endpoint', cookie: { [directive]: JSON.stringify({ deviceID: 'AA:BB', aid: 1, iid: 2 }) } },
        payload: {}
      }
    }, callback);

    expect(JSON.parse(control.mock.calls[0][1]).characteristics[0].value).toBe(mired);
    expect(callback.mock.calls[0][1].context.properties[0].value).toBe(kelvin);
  });
});

describe('validateEndpoint (deviceCleanup)', () => {
  // Load validateEndpoint in isolation, injecting the known endpoint set and reportDeviceError
  function loadValidateEndpoint(knownEndpointIds, reportDeviceError) {
    const content = fs.readFileSync(path.join(__dirname, 'alexaActions.js'), 'utf8');
    const start = content.indexOf('function validateEndpoint');
    const end = content.indexOf('function reportDeviceError', start);
    const source = content.substring(start, end).replace(/\/\*\*[\s\S]*$/, '');
    return new Function('isGone', 'reportDeviceError', `${source}\nreturn validateEndpoint;`)(id => knownEndpointIds.size > 0 && !knownEndpointIds.has(id), reportDeviceError);
  }

  const msg = (endpointId) => ({ directive: { header: { namespace: 'Alexa.PowerController', name: 'TurnOn' }, endpoint: { endpointId } } });
  let reportDeviceError, context;

  beforeEach(() => {
    reportDeviceError = jest.fn();
    context = { deviceCleanup: true, log: { warn: jest.fn() } };
  });

  test('allows everything when deviceCleanup is off', () => {
    const validate = loadValidateEndpoint(new Set(['known']), reportDeviceError);
    expect(validate.call({ ...context, deviceCleanup: false }, msg('unknown'))).toBe(true);
    expect(reportDeviceError).not.toHaveBeenCalled();
  });

  test('allows everything before discovery has populated the list', () => {
    const validate = loadValidateEndpoint(new Set(), reportDeviceError);
    expect(validate.call(context, msg('unknown'))).toBe(true);
    expect(reportDeviceError).not.toHaveBeenCalled();
  });

  test('allows directives without an endpoint (e.g. Discovery)', () => {
    const validate = loadValidateEndpoint(new Set(['known']), reportDeviceError);
    expect(validate.call(context, { directive: { header: { namespace: 'Alexa.Discovery' } } })).toBe(true);
  });

  test('allows a known endpoint', () => {
    const validate = loadValidateEndpoint(new Set(['known']), reportDeviceError);
    expect(validate.call(context, msg('known'))).toBe(true);
    expect(reportDeviceError).not.toHaveBeenCalled();
  });

  test('rejects and reports an unknown endpoint', () => {
    const validate = loadValidateEndpoint(new Set(['known']), reportDeviceError);
    const m = msg('unknown');
    expect(validate.call(context, m)).toBe(false);
    expect(reportDeviceError).toHaveBeenCalledWith(m, 'Unknown device');
    expect(context.log.warn).toHaveBeenCalled();
  });
});

describe('reportDeviceError (deviceCleanup)', () => {
  // Load reportDeviceError in isolation, injecting the known endpoint set and the pending report state
  function loadReportDeviceError(knownEndpointIds, pendingErrors, sendDeleteReport) {
    const content = fs.readFileSync(path.join(__dirname, 'alexaActions.js'), 'utf8');
    const start = content.indexOf('function reportDeviceError');
    const end = content.indexOf('function sendDeleteReport', start);
    const source = content.substring(start, end);
    return new Function('isGone', 'pendingErrors', 'sendDeleteReport', 'debug', 'CLEANUP_REFRESHES',
      `let errorReportTimer = null;\n${source}\nreturn reportDeviceError;`)(id => knownEndpointIds.size > 0 && !knownEndpointIds.has(id), pendingErrors, sendDeleteReport, () => { }, 3);
  }

  const msg = { directive: { header: { name: 'ReportState' }, endpoint: { endpointId: 'device-1' } } };
  let context, pendingErrors;

  beforeEach(() => {
    jest.useFakeTimers();
    pendingErrors = new Set();
    context = { log: { error: jest.fn() } };
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('schedules nothing before the first discovery has completed', () => {
    const sendDeleteReport = jest.fn();
    loadReportDeviceError(new Set(), pendingErrors, sendDeleteReport).call(context, msg);
    jest.advanceTimersByTime(31000);
    expect(pendingErrors.size).toBe(0);
    expect(sendDeleteReport).not.toHaveBeenCalled();
    expect(context.log.error).not.toHaveBeenCalled();
  });

  test('schedules a delete report once discovery has completed', () => {
    const sendDeleteReport = jest.fn();
    loadReportDeviceError(new Set(['other']), pendingErrors, sendDeleteReport).call(context, msg);
    expect(pendingErrors.has('device-1')).toBe(true);
    expect(context.log.error).toHaveBeenCalledWith('Error: Device not responding, scheduling delete report', 'device-1');
    jest.advanceTimersByTime(31000);
    expect(sendDeleteReport).toHaveBeenCalledTimes(1);
  });
});
