"use strict";

const process = require('process');
const crypto = require('crypto');
const mqtt = require('mqtt');
const debug = require('debug')('alexaLocal');
const Bottleneck = require('bottleneck');
const packageConfig = require('../../package.json');

// Reconnects back off exponentially, so a long outage recovers by itself without loading the cloud service
const MAX_TIMER = 2 ** 31 - 1; // About 24.8 days. Node runs a longer timer immediately, which would flood the cloud service
const TRIES_PER_WAIT = 3; // Tries at each wait before it doubles
const RECONNECT_JITTER = 0.2; // Up to 20% longer, so that clients don't all return at the same moment
const STABLE_CONNECTION = 5 * 60 * 1000; // A connection that lasted this long starts the back off over

let connection = {};
let count = 0;
let stableTimer;
let username;
let limiter;
let Characteristic;

module.exports = {
  alexaLocal,
  alexaEvent,
  alexaPriorityEvent,
  alexaShutdown
};

function alexaLocal(options) {
  debug("Connecting to Homebridge Smart Home Skill");

  // Configure rate limiting
  limiter = new Bottleneck({
    maxConcurrent: 1,
    highWater: 10,
    minTime: 10000,
    strategy: Bottleneck.strategy.BLOCK,
  });

  if (options.alexaService) {
    Characteristic = options.Characteristic;
    options.alexaService.setCharacteristic(
      Characteristic.ContactSensorState,
      Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
    );
  }

  limiter.on("dropped", () => {
    options.log("WARNING: (homebridge-alexa) Dropped event message, message rate too high.");
  });

  username = options.mqttOptions.username;
  count = 0;
  connection.client = mqtt.connect(options.mqttURL, options.mqttOptions);

  connection.client.on('connect', () => handleConnect(options));
  connection.client.on('close', () => clearTimeout(stableTimer));
  connection.client.on('offline', () => handleOffline(options));
  connection.client.on('reconnect', () => handleReconnect(options));
  connection.client.on('error', (err) => handleError(err, options));
}

function handleConnect(options) {
  debug('Connected to', options.mqttURL);

  clearTimeout(stableTimer);
  stableTimer = setTimeout(() => {
    count = 0;
    connection.client.options.reconnectPeriod = options.mqttOptions.reconnectPeriod;
  }, STABLE_CONNECTION);
  stableTimer.unref?.();

  if (options.alexaService) {
    options.alexaService.setCharacteristic(
      Characteristic.ContactSensorState,
      Characteristic.ContactSensorState.CONTACT_DETECTED
    );
  }

  connection.client.removeAllListeners('message');
  connection.client.subscribe(`command/${username}/#`);

  connection.client.publish(`presence/${username}/1`, JSON.stringify({
    Connected: username,
    version: packageConfig.version,
    transport: options.transport,
    keepalive: options.mqttOptions.keepalive,
    routines: options.routines,
  }));

  connection.client.publish(`presence/${username}/LWT`, 'Online', { qos: 1, retain: true });

  connection.client.on('message', (topic, message) => handleMessage(topic, message, options));
}

function handleMessage(topic, message, options) {
  try {
    const msg = JSON.parse(message.toString());
    const namespace = msg.directive.header.namespace;
    debug('Emitting', msg.directive.header.namespace, msg.directive.header.name, msg.directive.header.correlationToken, msg.directive.endpoint?.endpointId);
    if (options.validateEndpoint && !options.validateEndpoint(msg)) {
      const response = createAlexaErrorResponse(msg, "NO_SUCH_ENDPOINT");
      debug('Emitting Response', JSON.stringify(response));
      connection.client.publish(`response/${username}/1`, JSON.stringify(response));
    } else if (options.eventBus.listenerCount(namespace) > 0) {

      options.eventBus.emit(namespace, msg, (err, response) => {
        if (!response) {
          response = createAlexaErrorResponse(msg, "INTERNAL_ERROR");
          debug('Emitting Response', JSON.stringify(response));
          options.log.error("ERROR Response", JSON.stringify(msg));
        }
        connection.client.publish(`response/${username}/1`, JSON.stringify(response));
      });
    } else {
      debug('No listener for', namespace);
      const response = createAlexaErrorResponse(msg, "INVALID_DIRECTIVE");
      debug('Emitting Response', JSON.stringify(response));
      connection.client.publish(`response/${username}/1`, JSON.stringify(response));
    }
  } catch (err) {
    options.log.error(`ERROR: MQTT Message on topic "${topic}" triggered an internal error`, err);
  }
}

/**
 * alexaShutdown - on a clean Homebridge shutdown the broker doesn't send the last will, so publish Offline ourselves
 */
function alexaShutdown() {
  clearTimeout(stableTimer);
  if (connection.client?.connected) {
    connection.client.publish(`presence/${username}/LWT`, 'Offline', { qos: 1, retain: true });
    connection.client.end();
  }
}

function handleOffline(options) {
  debug('Client offline');

  if (options.alexaService) {
    options.alexaService.setCharacteristic(
      Characteristic.ContactSensorState,
      Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
    );
  }
}

function handleReconnect(options) {
  count++;
  // mqtt reads this when the attempt now starting fails, so it sets the wait before the next one
  connection.client.options.reconnectPeriod = reconnectDelay(count, options.mqttOptions.reconnectPeriod);
  debug('Client reconnecting, attempt', count, 'next in', connection.client.options.reconnectPeriod, 'ms');

  if (options.alexaService) {
    options.alexaService.setCharacteristic(
      Characteristic.ContactSensorState,
      Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
    );
  }

  if (count % 5 === 0) {
    options.log("ERROR: (homebridge-alexa) Review the README for troubleshooting.");
  }
}

function reconnectDelay(attempt, period) {
  return Math.min(Math.round(period * 2 ** Math.floor(attempt / TRIES_PER_WAIT) * (1 + Math.random() * RECONNECT_JITTER)), MAX_TIMER);
}

function handleError(err, options) {
  console.error('ERROR:', err.message, err.code);

  if (options.alexaService) {
    options.alexaService.setCharacteristic(
      Characteristic.ContactSensorState,
      Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
    );
  }

  switch (err.code) {
    case 5: {
      const errorMessage = process.uptime() < 20
        ? "Login failed. Validate credentials in config.json."
        : "Login failed. Validate configuration in config.json.";
      options.log.error(`ERROR: (homebridge-alexa) ${errorMessage}`);
      connection.client.end({ force: true });
      break;
    }
    case 'ECONNREFUSED':
      options.log.error("ERROR: Cloud service DDOS Protection triggered. Stop Homebridge for 5-10 minutes and try again.");
      break;
    default:
      debug('Unhandled error:', err);
  }
}

function alexaEvent(message) {
  var topic = "event/" + username + "/1";
  var publish = function (callback) {
    debug("Sending message", topic, JSON.stringify(message));
    connection.client.publish(topic, JSON.stringify(message), {
      retain: false
    }, callback);
  };
  limiter.submit(publish);
}

function alexaPriorityEvent(message) {
  var topic = "event/" + username + "/1";
  var publish = function (callback) {
    debug("Sending priority message", topic, JSON.stringify(message));
    connection.client.publish(topic, JSON.stringify(message), {
      retain: false
    }, callback);
  };
  limiter.submit({ priority: 4 }, publish);
}

const ERROR_MESSAGES = {
  INVALID_DIRECTIVE: "No listener for directive",
  NO_SUCH_ENDPOINT: "Endpoint is not known to Homebridge",
  INTERNAL_ERROR: "No response from Homebridge",
};

function createAlexaErrorResponse(message, type) {
  const response = {
    event: {
      header: {
        name: "ErrorResponse",
        namespace: "Alexa",
        payloadVersion: "3",
        messageId: crypto.randomUUID(),
        // The cloud service matches a response to its waiting request by this; without it the request times out
        correlationToken: message.directive.header.correlationToken,
      },
      payload: {
        type: type || "INVALID_DIRECTIVE",
        message: ERROR_MESSAGES[type || "INVALID_DIRECTIVE"] || "Error handling directive",
      },
    },
  };
  const endpointId = message.directive.endpoint?.endpointId;
  if (endpointId) {
    response.event.endpoint = { endpointId };
  }
  return response;
}
