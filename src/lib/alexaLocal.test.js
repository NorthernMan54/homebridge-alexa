/* global Buffer */
const process = require('process');
const mqtt = require('mqtt');
const Bottleneck = require('bottleneck');
const { alexaLocal, alexaEvent, alexaPriorityEvent, alexaShutdown } = require('./alexaLocal');

jest.mock('mqtt');
jest.mock('bottleneck');

describe('alexaLocal', () => {
  let options;
  let mockClient;
  let mockLimiter;
  const handler = (event) => mockClient.on.mock.calls.find(([name]) => name === event)[1];

  beforeEach(() => {
    options = {
      mqttURL: 'mqtt://test.mosquitto.org',
      mqttOptions: { username: 'testUser', reconnectPeriod: 65000 },
      alexaService: {
        setCharacteristic: jest.fn()
      },
      Characteristic: {
        ContactSensorState: {
          CONTACT_DETECTED: 'CONTACT_DETECTED',
          CONTACT_NOT_DETECTED: 'CONTACT_NOT_DETECTED'
        }
      },
      eventBus: {
        listenerCount: jest.fn().mockReturnValue(1),
        emit: jest.fn()
      },
      log: jest.fn()
    };

    options.log.error = jest.fn();

    mockClient = {
      options: { reconnectPeriod: 65000 },
      on: jest.fn(),
      publish: jest.fn(),
      subscribe: jest.fn(),
      removeAllListeners: jest.fn(),
      end: jest.fn()
    };
    sleep(1);

    mqtt.connect.mockReturnValue(mockClient);

    mockLimiter = {
      submit: jest.fn(),
      on: jest.fn()
    };

    Bottleneck.mockImplementation(() => mockLimiter);
  });

  test('should connect to MQTT broker and set up event handlers', () => {
    alexaLocal(options);

    expect(mqtt.connect).toHaveBeenCalledWith(options.mqttURL, options.mqttOptions);
    expect(mockClient.on).toHaveBeenCalledWith('connect', expect.any(Function));
    expect(mockClient.on).toHaveBeenCalledWith('offline', expect.any(Function));
    expect(mockClient.on).toHaveBeenCalledWith('reconnect', expect.any(Function));
    expect(mockClient.on).toHaveBeenCalledWith('error', expect.any(Function));
  });

  test('should handle successful connection', () => {
    alexaLocal(options);

    const connectHandler = handler('connect');
    connectHandler();

    expect(mockClient.subscribe).toHaveBeenCalledWith('command/testUser/#');
    expect(mockClient.publish).toHaveBeenCalledWith('presence/testUser/1', expect.any(String));
    expect(options.alexaService.setCharacteristic).toHaveBeenCalledWith(
      options.Characteristic.ContactSensorState,
      options.Characteristic.ContactSensorState.CONTACT_DETECTED
    );
  });

  test('should handle offline event', () => {
    alexaLocal(options);

    const offlineHandler = handler('offline');
    offlineHandler();

    expect(options.alexaService.setCharacteristic).toHaveBeenCalledWith(
      options.Characteristic.ContactSensorState,
      options.Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
    );
  });

  test('should handle reconnect event', () => {
    alexaLocal(options);

    const reconnectHandler = handler('reconnect');
    reconnectHandler();

    expect(options.alexaService.setCharacteristic).toHaveBeenCalledWith(
      options.Characteristic.ContactSensorState,
      options.Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
    );
  });

  test('should handle error event', () => {
    // The message depends on uptime (credentials while starting up); fix it, or a slow suite fails this test
    const uptime = jest.spyOn(process, 'uptime').mockReturnValue(5);
    alexaLocal(options);

    const errorHandler = handler('error');
    const error = new Error('Test error');
    error.code = 5;
    errorHandler(error);

    expect(options.alexaService.setCharacteristic).toHaveBeenCalledWith(
      options.Characteristic.ContactSensorState,
      options.Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
    );
    expect(options.log.error).toHaveBeenCalledWith(expect.stringContaining('ERROR: (homebridge-alexa) Login failed. Validate credentials in config.json.'));
    uptime.mockRestore();
  });

  test('should publish alexaEvent', () => {
    alexaLocal(options);
    const message = { test: 'message' };

    alexaEvent(message);

    expect(mockLimiter.submit).toHaveBeenCalledWith(expect.any(Function));
  });

  test('should publish alexaPriorityEvent', () => {
    alexaLocal(options);
    const message = { test: 'priorityMessage' };

    alexaPriorityEvent(message);

    expect(mockLimiter.submit).toHaveBeenCalledWith({ priority: 4 }, expect.any(Function));
  });

  describe('reconnect back off', () => {
    const MINUTE = 60 * 1000;
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });
    const attempt = () => {
      handler('reconnect')();
      return mockClient.options.reconnectPeriod;
    };

    test('doubles the wait after every third try', () => {
      jest.spyOn(Math, 'random').mockReturnValue(0);
      alexaLocal(options);
      // The first try already waited 65 seconds
      expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(attempt)).toEqual([65000, 65000, 130000, 130000, 130000, 260000, 260000, 260000, 520000]);
    });

    test('adds up to 20% so that clients spread out', () => {
      jest.spyOn(Math, 'random').mockReturnValue(1);
      alexaLocal(options);
      expect(attempt()).toBe(78000);
    });

    test('never gives up, or waits longer than a timer can', () => {
      alexaLocal(options);
      for (let i = 0; i < 2000; i++) {
        attempt();
      }
      expect(mockClient.end).not.toHaveBeenCalled();
      expect(mockClient.options.reconnectPeriod).toBe(2 ** 31 - 1);
    });

    test('starts over after 5 minutes of connection', () => {
      alexaLocal(options);
      [1, 2, 3].forEach(attempt);
      expect(mockClient.options.reconnectPeriod).toBeGreaterThanOrEqual(130000);
      handler('connect')();
      jest.advanceTimersByTime(5 * MINUTE);
      expect(mockClient.options.reconnectPeriod).toBe(65000);
    });

    test('keeps backing off when the connection drops early', () => {
      jest.spyOn(Math, 'random').mockReturnValue(0);
      alexaLocal(options);
      [1, 2, 3, 4, 5].forEach(attempt);
      handler('connect')();
      jest.advanceTimersByTime(MINUTE);
      handler('close')();
      jest.advanceTimersByTime(10 * MINUTE);
      expect(attempt()).toBe(260000);
    });
  });

  describe('LWT presence', () => {
    test("publishes retained Online on connect", () => {
      alexaLocal(options);
      handler('connect')();
      expect(mockClient.publish).toHaveBeenCalledWith("presence/testUser/LWT", "Online", { qos: 1, retain: true });
    });

    test("publishes retained Offline and disconnects on shutdown", () => {
      alexaLocal(options);
      mockClient.connected = true;
      mockClient.end = jest.fn();
      alexaShutdown();
      expect(mockClient.publish).toHaveBeenCalledWith("presence/testUser/LWT", "Offline", { qos: 1, retain: true });
      expect(mockClient.end).toHaveBeenCalled();
    });
  });

  describe('handleMessage', () => {
    // Connects with the given options and returns the MQTT message handler
    const connect = (extra = {}) => {
      const opts = Object.assign({}, options, extra);
      alexaLocal(opts);
      mockClient.on.mock.calls.find((call) => call[0] === 'connect')[1]();
      mockClient.publish.mockClear();
      opts.eventBus.emit.mockClear();
      return { opts, handle: mockClient.on.mock.calls.filter((call) => call[0] === 'message').pop()[1] };
    };
    const published = () => mockClient.publish.mock.calls
      .filter((call) => call[0] === 'response/testUser/1')
      .map((call) => JSON.parse(call[1]));
    const errorType = (response) => response.event.payload.type;
    const errorMessage = (response) => response.event.payload.message;

    test('emits the directive on its namespace and publishes the handler response', () => {
      const { opts, handle } = connect();
      handle('command/testUser/1', Buffer.from(JSON.stringify(message1)));
      expect(opts.eventBus.emit).toHaveBeenCalledWith('Alexa', message1, expect.any(Function));
      opts.eventBus.emit.mock.calls[0][2](null, { event: { ok: true } });
      expect(published()).toEqual([{ event: { ok: true } }]);
      expect(typeof mockClient.publish.mock.calls[0][1]).toBe('string');
      expect(opts.log.error).not.toHaveBeenCalled();
    });

    test('publishes INTERNAL_ERROR and logs when the handler returns no response', () => {
      const { opts, handle } = connect();
      handle('command/testUser/1', JSON.stringify(message1));
      opts.eventBus.emit.mock.calls[0][2](new Error('failed'));
      const [response] = published();
      expect(errorType(response)).toBe('INTERNAL_ERROR');
      expect(errorMessage(response)).toBe('No response from Homebridge');
      expect(response.event.header).toEqual(expect.objectContaining({ name: 'ErrorResponse', namespace: 'Alexa', payloadVersion: '3' }));
      expect(response.event.header.messageId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(response.event.header.messageId).not.toBe(message1.directive.header.messageId);
      expect(response.event.endpoint).toEqual({ endpointId: message1.directive.endpoint.endpointId });
      expect(opts.log.error).toHaveBeenCalledWith('ERROR Response', JSON.stringify(message1));
    });

    test('publishes NO_SUCH_ENDPOINT and does not emit when validateEndpoint rejects', () => {
      const validateEndpoint = jest.fn(() => false);
      const { opts, handle } = connect({ validateEndpoint });
      handle('command/testUser/1', JSON.stringify(message1));
      expect(validateEndpoint).toHaveBeenCalledWith(message1);
      expect(opts.eventBus.emit).not.toHaveBeenCalled();
      expect(published().map(errorType)).toEqual(['NO_SUCH_ENDPOINT']);
      expect(published().map(errorMessage)).toEqual(['Endpoint is not known to Homebridge']);
      expect(published()[0].event.endpoint).toEqual({ endpointId: message1.directive.endpoint.endpointId });
    });

    test('emits when validateEndpoint accepts', () => {
      const { opts, handle } = connect({ validateEndpoint: jest.fn(() => true) });
      handle('command/testUser/1', JSON.stringify(message1));
      expect(opts.eventBus.emit).toHaveBeenCalledTimes(1);
      expect(published()).toEqual([]);
    });

    test('emits when no validateEndpoint is configured', () => {
      const { opts, handle } = connect({ validateEndpoint: undefined });
      handle('command/testUser/1', JSON.stringify(message1));
      expect(opts.eventBus.emit).toHaveBeenCalledTimes(1);
    });

    test('publishes INVALID_DIRECTIVE and does not emit when nothing listens on the namespace', () => {
      const { opts, handle } = connect({ eventBus: { listenerCount: jest.fn(() => 0), emit: jest.fn() } });
      handle('command/testUser/1', JSON.stringify(message1));
      expect(opts.eventBus.listenerCount).toHaveBeenCalledWith('Alexa');
      expect(opts.eventBus.emit).not.toHaveBeenCalled();
      expect(published().map(errorType)).toEqual(['INVALID_DIRECTIVE']);
      expect(published().map(errorMessage)).toEqual(['No listener for directive']);
    });

    test('checks validateEndpoint before looking for a listener', () => {
      const listenerCount = jest.fn(() => 0);
      const { handle } = connect({ validateEndpoint: jest.fn(() => false), eventBus: { listenerCount, emit: jest.fn() } });
      handle('command/testUser/1', JSON.stringify(message1));
      expect(listenerCount).not.toHaveBeenCalled();
      expect(published().map(errorType)).toEqual(['NO_SUCH_ENDPOINT']);
    });

    test('leaves endpoint out of the error when the directive has none', () => {
      const { handle } = connect({ eventBus: { listenerCount: jest.fn(() => 0), emit: jest.fn() } });
      const discovery = { directive: { header: { namespace: 'Alexa.Discovery', name: 'Discover', messageId: 'abc' }, payload: {} } };
      handle('command/testUser/1', JSON.stringify(discovery));
      const [response] = published();
      expect(errorType(response)).toBe('INVALID_DIRECTIVE');
      expect(response.event.endpoint).toBeUndefined();
    });

    test.each([
      ['NO_SUCH_ENDPOINT', { validateEndpoint: () => false }],
      ['INVALID_DIRECTIVE', { eventBus: { listenerCount: () => 0, emit: jest.fn() } }],
      ['INTERNAL_ERROR', { eventBus: { listenerCount: () => 1, emit: jest.fn((namespace, msg, callback) => callback(new Error('failed'))) } }],
    ])('returns the correlationToken of the directive in %s', (type, extra) => {
      const { handle } = connect(extra);
      handle('command/testUser/1', JSON.stringify(message1));
      const [response] = published();
      expect(errorType(response)).toBe(type);
      expect(response.event.header.correlationToken).toBe(message1.directive.header.correlationToken);
    });

    test('leaves correlationToken out of the error when the directive has none', () => {
      const { handle } = connect({ validateEndpoint: () => false });
      handle('command/testUser/1', JSON.stringify({ directive: { header: { namespace: 'Alexa.Discovery', name: 'Discover', messageId: 'abc' }, payload: {} } }));
      expect(published()[0].event.header).not.toHaveProperty('correlationToken');
    });

    test('gives each error response its own messageId', () => {
      const { handle } = connect({ eventBus: { listenerCount: jest.fn(() => 0), emit: jest.fn() } });
      handle('command/testUser/1', JSON.stringify(message1));
      handle('command/testUser/1', JSON.stringify(message1));
      const [first, second] = published();
      expect(first.event.header.messageId).not.toBe(second.event.header.messageId);
    });

    test('logs and publishes nothing for a message that is not JSON', () => {
      const { opts, handle } = connect();
      handle('command/testUser/1', 'not json');
      expect(opts.log.error).toHaveBeenCalledWith('ERROR: MQTT Message on topic "command/testUser/1" triggered an internal error', expect.any(SyntaxError));
      expect(mockClient.publish).not.toHaveBeenCalled();
      expect(opts.eventBus.emit).not.toHaveBeenCalled();
    });

    test('logs and publishes nothing for a message without a directive header', () => {
      const { opts, handle } = connect();
      handle('command/testUser/1', JSON.stringify({ directive: {} }));
      expect(opts.log.error).toHaveBeenCalledWith(expect.stringContaining('triggered an internal error'), expect.any(TypeError));
      expect(mockClient.publish).not.toHaveBeenCalled();
    });
  });

  describe('MQTT Message Handler', () => {
    test("Without Response - should generate alexaErrorResponse", async () => {
      alexaLocal(options);
      const connectHandler = handler('connect');
      connectHandler();
      mockClient.publish.mockClear();
      // await sleep(10000);
      // Find the message handler from mockClient.on calls
      const messageHandler = mockClient.on.mock.calls.find(
        (call) => call[0] === "message"
      )[1];

      // Simulate an incoming MQTT message
      const topic = "command/testUser/1";
      const payload = JSON.stringify(message1);

      messageHandler(topic, payload);

      // Verify eventBus.emit was called with the received message
      expect(options.eventBus.emit).toHaveBeenCalledWith("Alexa", message1, expect.any(Function));

      const emitCallback = options.eventBus.emit.mock.calls.find(
        (call) => call[0] === "Alexa"
      )[2];

      expect(emitCallback).toBeInstanceOf(Function); // Ensure it's a function

      // Call the captured callback
      emitCallback();

      const [responseTopic, body] = mockClient.publish.mock.calls[0];
      expect(responseTopic).toBe("response/testUser/1");
      expect(JSON.parse(body).event.payload).toEqual({ type: "INTERNAL_ERROR", message: "No response from Homebridge" });
      expect(options.log.error).toHaveBeenCalledWith("ERROR Response", JSON.stringify(message1));
      expect(options.log.error).toHaveBeenCalledTimes(1);
    });

    test("deviceCleanup - rejected endpoint is not emitted and gets an error response", async () => {
      const validateEndpoint = jest.fn(() => false);
      alexaLocal({ ...options, validateEndpoint });
      const connectHandler = handler('connect');
      connectHandler();
      mockClient.publish.mockClear();
      options.eventBus.emit.mockClear();
      const messageHandler = mockClient.on.mock.calls.filter(
        (call) => call[0] === "message"
      ).pop()[1];

      messageHandler("command/testUser/1", JSON.stringify(message1));

      expect(validateEndpoint).toHaveBeenCalledWith(message1);
      expect(options.eventBus.emit).not.toHaveBeenCalled();
      expect(mockClient.publish).toHaveBeenCalledWith("response/testUser/1", expect.stringContaining("ErrorResponse"));
    });

    test("With Response", async () => {
      alexaLocal(options);
      const connectHandler = handler('connect');
      connectHandler();
      mockClient.publish.mockClear();
      // await sleep(10000);
      // Find the message handler from mockClient.on calls
      const messageHandler = mockClient.on.mock.calls.find(
        (call) => call[0] === "message"
      )[1];

      // Simulate an incoming MQTT message
      const topic = "command/testUser/1";
      const payload = JSON.stringify(message1);

      messageHandler(topic, payload);

      // Verify eventBus.emit was called with the received message
      expect(options.eventBus.emit).toHaveBeenCalledWith("Alexa", message1, expect.any(Function));

      const emitCallback = options.eventBus.emit.mock.calls.find(
        (call) => call[0] === "Alexa"
      )[2];

      expect(emitCallback).toBeInstanceOf(Function); // Ensure it's a function

      // Call the captured callback
      emitCallback(null, message1);

      expect(mockClient.publish).toHaveBeenCalledWith('response/testUser/1', JSON.stringify(message1));
      expect(options.log.error).toHaveBeenCalledTimes(0);

    });
  });
});

const message1 = { "directive": { "header": { "namespace": "Alexa", "name": "ReportState", "payloadVersion": "3", "messageId": "1cb7b217-3c2d-40e3-ab3d-fb66fb8bca2f", "correlationToken": "AAAAAAAAAAD9h7NYdun8GkFXkq4RJRZvAAIAAAAAAADHILDp6OTWHFoOX24pkmhvbtYnQ8g2cZAZwwHKZaR7/SF/tatX8I5tEBULWfoqY9WqeLu/WmF2n2mq4RFpbVg6yRZMPdeRbllXqMsG+tSGiiVmdyYT7BP32HlAELpOwtSXbnxNqGomxV7dqfZO2HYAj6qXSLUbnXYmSO7pDiMqT/PUbPSO+1MhcjYSF1UGV11JFihHGNuUyd0VN/bUoW46YWbxzB/zYPk+RUqA1uOfUzVWso8NuDNsE2BWFe4xO1thtJCOQjS9Wo5VA0avOeLO48aMNQ4Awby4aJWW+WzT+qp3v5xqQMwa3m0r8b89CTT2L4LcSD+A5JGE5nwppZyXjFeqgX5W1bY41z6cwjL6U+nW9xhQUzMXDDZ0/nD6bw77+oYQBkes2eexQbUgcl3cjw5OrmdbseOcyo4THzNRfuhZbebMQ/jTEameb/GnFWHoXdmpmR8Md5sEaDXv3X6Qfi2oCw7OXzuCBTHngGf82xw6wQd6ETymES0mZdsvwHTL3HUQBhR6xrAcg4MBPYuGSgVSiAAtresmexfxCDvYIcFf1o6c78w+o3c+w4Cprg6sU+OeF16ouuAjhs3qbX+sgmV9W9tWBPGirQA1WXvePz3LP8SPyjj0BAQ9nnr0tJ59jMtSaRwu6FFnwheVSAyZihggIVTD1pQ+nusFrJkahA==" }, "endpoint": { "endpointId": "Njk6NjI6Qjc6QUU6Mzg6RDQtRGVmYXVsdCBNb2RlbC1OUkNIS0IgLSBMYUNyb3NzZS1UWDE0MVctQmFja3lhcmQtMDAwMDAwOEEtMDAwMC0xMDAwLTgwMDAtMDAyNkJCNzY1Mjkx", "cookie": { "ReportState": "[{\"interface\":\"Alexa.TemperatureSensor\",\"deviceID\":\"TemperatureSensor-Ok\",\"aid\":52,\"iid\":12}]" } }, "payload": {} } };

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}