var HAPNodeJSClient = require('hap-node-client').HAPNodeJSClient;
var Homebridges = require('./parse/Homebridges.js').Homebridges;
var alexaMessages = require('./alexaMessages.js');
var messages = require('./parse/messages');
var debug = require('debug')('alexaActions');
var debugCamera = require('debug')('alexa:camera:form');
var debugMessages = require('debug')('alexa:camera:messages');
var alexaLocal = require('./alexaLocal.js');
var CameraSessions = require('./camera/sessions.js').CameraSessions;
var cameraUtils = require('./camera/cameraUtils.js');
var CameraError = cameraUtils.CameraError;
const process = require('process');
const { Buffer } = require('buffer');

const NEUTRAL_WHITE = 250; // mireds, 4000K

var homebridge;
var hbDevices;
const CLEANUP_REFRESHES = 3; // deviceCleanup only removes a device missing from this many refreshes in a row
var recentEndpointIds = []; // endpointIds from each of the last CLEANUP_REFRESHES refreshes, newest last
var cameraSessions;

module.exports = {
  alexaDiscovery: alexaDiscovery,
  alexaColorTemperatureController: alexaColorTemperatureController,
  alexaPlaybackController: alexaPlaybackController,
  alexaPowerController: alexaPowerController,
  alexaThermostatController: alexaThermostatController,
  alexaColorController: alexaColorController,
  alexaPowerLevelController: alexaPowerLevelController,
  alexaSpeaker: alexaSpeaker,
  alexaStepSpeaker: alexaStepSpeaker,
  alexaMessage: alexaMessage,
  alexaEvent: alexaEvent,
  registerEvents: registerEvents,
  hapDiscovery: hapDiscovery,
  alexaLockController: alexaLockController,
  alexaChannelController: alexaChannelController,
  alexaInputController: alexaInputController,
  alexaRangeController: alexaRangeController,
  alexaModeController: alexaModeController,
  alexaRTCSessionController: alexaRTCSessionController,
  destroy: destroy,
  shutdownCameras: shutdownCameras,
  setHomebridge: setHomebridge,
  validateEndpoint: validateEndpoint
};

// When Homebridge rejects the PIN, hap-node-client puts the PIN in the error, and errors go to the log and to the cloud
function hidePin(client) {
  ['HAPcontrolByDeviceID', 'HAPstatusByDeviceID', 'HAPeventByDeviceID'].forEach((method) => {
    const original = client[method];
    if (typeof original === 'function') {
      client[method] = function (deviceID, body, callback) {
        return original.call(client, deviceID, body, (err, ...rest) => {
          if (err?.message) {
            err.message = err.message.replace(/(invalid PIN).*/is, '$1');
          }
          callback(err, ...rest);
        });
      };
    }
  });
  return client;
}

function hapDiscovery(options) {
  homebridge = hidePin(new HAPNodeJSClient(options));

  homebridge.on('Ready', function () {
    alexaDiscovery.call(options, null, function () {
      // debug("Events", options);
      if (options.routines) {
        registerEvents(messages.checkEventDeviceList.call(options, hbDevices.toEvents()));
      }
    });
  });

  homebridge.on('hapEvent', function (event) {
    // debug("Event Relay - 2", event);
    options.eventBus.emit('hapEvent', event);
  });
  // debug("Event Relay - 1", homebridge);
}

// Used for testing

// Ends every live view. Each view's converters are killed before this returns; ending the HAP streams completes after.
function shutdownCameras() {
  return cameraSessions ? cameraSessions.endAll() : Promise.resolve();
}

function destroy() {
  if (cameraSessions) {
    cameraSessions.endAll();
  }
  homebridge.destroy();
}

function setHomebridge(hb) {
  homebridge = hb;
}

function registerEvents(message) {
  // debug("registerEvents", message);

  var HBMessage = [];

  for (const key in message) {
    var endpoint = JSON.parse(key);
    var device = {
      "aid": endpoint.aid,
      "iid": endpoint.iid,
      "ev": true
    };

    var x = {
      "deviceID": endpoint.deviceID
    };

    if (HBMessage[JSON.stringify(x)]) {
      HBMessage[JSON.stringify(x)].characteristics.push(device);
    } else {
      HBMessage[JSON.stringify(x)] = {
        "characteristics": [device]
      };
    }
  }
  for (const register in HBMessage) {
    // console.log("send", instance, HBMessage[instance]);
    var hbInstance = JSON.parse(register);
    debug("Event Register %s ->", hbInstance.deviceID, HBMessage[register]);
    homebridge.HAPeventByDeviceID(hbInstance.deviceID, JSON.stringify(HBMessage[register]), function (err, status) {
      if (!err) {
        // debug("Registered Event %s:%s ->", hbInstance.host, hbInstance.port, status);
      } else {
        debug("Error: Event Register %s:%s ->", hbInstance.deviceID, err, status);
      }
    });
  }
}

function alexaDiscovery(message, callback) {
  // debug('alexaDiscovery', this);
  homebridge.HAPaccessories(function (endPoints) {
    // debug("alexaDiscovery", this);
    if (this.debug) {
      const fs = require('fs');
      const storagePath = this.api.user.storagePath() + '/homebridge-alexa-endpoints.json';
      this.log.warn("Writing Homebridge endpoints to", storagePath);
      fs.writeFileSync(storagePath, JSON.stringify(endPoints, null, 2));
    }
    var response;

    hbDevices = new Homebridges(endPoints, this);
    response = hbDevices.toAlexa(this, message);
    response.event.payload.endpoints.filter(endpoint => endpoint.cookie && endpoint.cookie.Camera).forEach(function (endpoint) {
      debugCamera("%s camera: %s", endpoint.friendlyName, cameraFormName(JSON.parse(endpoint.cookie.Camera)));
    });

    // debug("RESPONSE", JSON.stringify(response, null, 2));

    response.event.payload.endpoints = checkDeviceList.call(this, response.event.payload.endpoints);
    response.event.payload.endpoints = removeLargeCookieEndpoints.call(this, response.event.payload.endpoints);
    response.event.payload.endpoints = removeDuplicateEndpoints.call(this, response.event.payload.endpoints);
    recordDiscovery(response.event.payload.endpoints, !message);

    var deleteSeen = [];

    for (let i = 0; i < response.event.payload.endpoints.length; i++) {
      var endpoint = response.event.payload.endpoints[i];
      if (deleteSeen[endpoint.friendlyName]) {
        this.log("WARNING: Duplicate device name", endpoint.friendlyName);
        // response.event.payload.endpoints.splice(i, 1);
      } else {
        deleteSeen[endpoint.friendlyName] = true;
      }
    }

    if (response && response.event.payload.endpoints.length < 1) {
      if (process.uptime() > 600) {
        this.log.error("ERROR: HAP Discovery failed, please review config");
      } else {
        debug("alexaDiscovery - startup pass found no devices, refresh will retry");
      }
    } else {
      if (process.uptime() > 600) { // Only use console during startup
        debug("alexaDiscovery - returned %s devices", response.event.payload.endpoints.length);
      } else {
        var mdnsCache = homebridge.mdnsCache();
        var output = "";
        for (const instance in mdnsCache) {
          output = output + '\nHomebridge Accessory Information Dump for ' + mdnsCache[instance].name;
          // debug('Homebridge Accessory Instance Dump for', mdnsCache[instance].name);
          output = output + '\ncurl -X PUT ' + mdnsCache[instance].url + '/accessories --header "Content-Type:Application/json" --header "authorization: ' + this.pin + '"\n';
        }
        // debug(output);
        this.log("alexaDiscovery - returned %s devices", response.event.payload.endpoints.length);
      }
      if (response.event.payload.endpoints.length > 300) {
        this.log("ERROR: Maximum devices/accessories of 300 exceeded.");
      }
    }
    if (this.debug) {
      const fs = require('fs');
      const storagePath = this.api.user.storagePath() + '/homebridge-alexa-discovery.json';
      this.log.warn("Writing Alexa Discovery Response to", storagePath);
      fs.writeFileSync(storagePath, JSON.stringify(response, null, 2));
    }
    callback(null, response);
  }.bind(this));
}

// Maximum cookie size is 5K

function removeLargeCookieEndpoints(endpoints) {
  var response = [];
  endpoints.forEach((endpoint) => {
    // debug("Cookie Object: ", JSON.stringify(endpoint.cookie).length);
    if (JSON.stringify(endpoint.cookie).length < 5000) {
      response.push(endpoint);
    } else {
      console.log("ERROR: Large endpoint Cookie, removing endpointID =>", endpoint.friendlyName);
    }
  });

  // console.log(response.length);
  // console.log(response);
  return (response);
}

function removeDuplicateEndpoints(endpoints) {
  var deleteSeen = [];
  var response = [];
  endpoints.forEach((endpoint) => {
    if (deleteSeen[endpoint.endpointId]) {
      this.log("ERROR: Parsing failed, removing duplicate endpointID =>", endpoint.friendlyName);
    } else {
      response.push(endpoint);
    }
    deleteSeen[endpoint.endpointId] = true;
  });
  return (response);
}

function checkDeviceList(endpoints) {
  if (this.deviceList && this.deviceList.length > 0 && ['allow', 'deny'].includes(this.deviceListHandling)) {
    this.log(`INFO: DeviceList - The following devices are ${this.deviceListHandling} =>`, this.deviceList);
    invalidDevicePatterns(this.deviceList).forEach((pattern) => {
      this.log.error(`ERROR: deviceList entry '${pattern}' is not a valid regular expression, so it only matches a device with exactly that name. To match names ending in a word, use '.*Lamp' rather than '*Lamp'.`);
    });
    var response = [];
    endpoints.forEach((endpoint) => {
      if (this.deviceListHandling === "allow") {
        if (verifyDeviceInList(this.deviceList, endpoint.friendlyName)) {
          response.push(endpoint);
          this.log("INFO: DeviceList - allow =>", endpoint.friendlyName);
        }
      } else if (this.deviceListHandling === "deny") {
        if (verifyDeviceInList(this.deviceList, endpoint.friendlyName)) {
          this.log("INFO: DeviceList - deny =>", endpoint.friendlyName);
        } else {
          response.push(endpoint);
        }
      }
    });
    return (response);
  } else {
    // this.log("INFO: DeviceList empty feature not enabled or config error in deviceListHandling");
    return endpoints;
  }
}

// An entry matches a device with exactly that name, or as a regular expression. A blank entry matches nothing
function verifyDeviceInList(deviceList, deviceName) {
  return deviceList.some(function (pattern) {
    if (typeof pattern !== 'string' || !pattern.trim()) return false;
    if (deviceName === pattern) return true;
    try {
      return new RegExp(pattern).test(deviceName);
    } catch {
      return false; // Not a valid regular expression, so only the exact name matches
    }
  });
}

function invalidDevicePatterns(deviceList) {
  return deviceList.filter(function (pattern) {
    try {
      new RegExp(pattern);
      return false;
    } catch {
      return true;
    }
  });
}

/**
 * getCurrentValue - Read the current value of a characteristic, for directives that adjust it
 *
 * @param  {object} haAction   deviceID, aid and iid of the characteristic
 * @param  {function} callback function(err, value), err is set if Homebridge can't be reached or the device returned no value
 */
function getCurrentValue(haAction, callback) {
  homebridge.HAPstatusByDeviceID(haAction.deviceID, "?id=" + haAction.aid + "." + haAction.iid, function (err, status) {
    const characteristic = status?.characteristics?.[0];
    if (!err && typeof characteristic?.value !== 'number') {
      err = new Error('Homebridge Error: ' + (characteristic?.status || 'no value returned'));
    }
    callback(err, characteristic?.value);
  });
}

// Keeps a color temperature, in mireds, within the light's range. Devices discovered before 0.11.0 have no range in their cookie
function clampMireds(mireds, haAction) {
  return Math.min(Math.max(mireds, haAction.minValue ?? 140), haAction.maxValue ?? 500);
}

function alexaColorTemperatureController(message, callback) {
  var action = message.directive.header.name;
  var colorTemperature;

  try {
    var haAction = JSON.parse(message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaColorTemperatureController missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }
  switch (action.toLowerCase()) {
    case "decreasecolortemperature":
    case "increasecolortemperature":
      // This characteristic describes color temperature which is represented in the reciprocal megakelvin (MK-1) or mirek scale. MK = 1,000,000 / K where MK is the desired mirek value and K is temperature in Kelvins.

      getCurrentValue(haAction, function (err, currentValue) {
        this.log("ColorTemperatureController-get", action, haAction.deviceID, currentValue, err);
        if (err) {
          callback(err, alexaMessages.alexaResponse(message, "", err));
          return;
        }

        // Alexa's increase means cooler, which is a lower mired value
        var colorTemperatureDelta = -40;
        if (action.toLowerCase() === "decreasecolortemperature") {
          colorTemperatureDelta = 40;
        }
        colorTemperature = clampMireds(currentValue + colorTemperatureDelta, haAction);
        var body = {
          "characteristics": [{
            "aid": haAction.aid,
            "iid": haAction.iid,
            "value": colorTemperature
          }]
        };
        homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
          this.log("ColorTemperatureController-change", action, haAction.deviceID, status, body, err);
          var response = alexaMessages.alexaResponse(message, status, err, _round(1000000 / colorTemperature));
          callback(err, response);
        }.bind(this));
      }.bind(this));
      break;
    case "setcolortemperature":
      var requestedMireds = _round(1000000 / message.directive.payload.colorTemperatureInKelvin);
      colorTemperature = clampMireds(requestedMireds, haAction);
      // Tell Alexa what the light was set to, if it couldn't do what was asked
      var kelvin = colorTemperature === requestedMireds ? message.directive.payload.colorTemperatureInKelvin : _round(1000000 / colorTemperature);
      var body = {
        "characteristics": [{
          "aid": haAction.aid,
          "iid": haAction.iid,
          "value": colorTemperature
        }]
      };
      homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
        if (err) {
          this.log.error(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
        } else if (status) {
          this.log.warn(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
        } else {
          this.log(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
        }
        var response = alexaMessages.alexaResponse(message, status, err, kelvin);
        callback(err, response);
      }.bind(this));
      break;
  }
}

function alexaPlaybackController(message, callback) {
  var action = message.directive.header.name;
  try {
    var haAction = JSON.parse(message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaPlaybackController missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }
  var body = {
    "characteristics": [{
      "aid": haAction.aid,
      "iid": haAction.iid,
      "value": haAction.value
    }]
  };
  homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
    if (err) {
      this.log.error(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
    } else if (status) {
      this.log.warn(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    } else {
      this.log(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    }
    var response = alexaMessages.alexaResponse(message, status, err);
    callback(err, response);
  }.bind(this));
}

function alexaInputController(message, callback) {
  var action = message.directive.payload.input;
  try {
    var haAction = JSON.parse(message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaInputController missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }
  var body = {
    "characteristics": [{
      "aid": haAction.aid,
      "iid": haAction.iid,
      "value": haAction.value
    }]
  };
  homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
    if (err) {
      this.log.error(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
    } else if (status) {
      this.log.warn(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    } else {
      this.log(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    }
    var response = alexaMessages.alexaResponse(message, status, err);
    callback(err, response);
  }.bind(this));
}

function alexaPowerController(message, callback) {
  var action = message.directive.header.name;
  try {
    var haAction = JSON.parse(message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaPowerController missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }
  var body = {
    "characteristics": [{
      "aid": haAction.aid,
      "iid": haAction.iid,
      "value": haAction.value
    }]
  };
  homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
    if (err) {
      this.log.error(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
    } else if (status) {
      this.log.warn(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    } else {
      this.log(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    }
    var response = alexaMessages.alexaResponse(message, status, err);
    callback(err, response);
  }.bind(this));
}

function alexaModeController(message, callback) {
  const action = message.directive.header.name;
  var response;
  try {
    var haAction = JSON.parse(message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaModeController missing action", action, e.message, message.directive.endpoint.cookie);
    response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }
  var value;
  switch (message.directive.payload.mode) {
    case "Position.Down":
      value = 1;
      break;
    case "Position.Up":
      value = 0;
      break;
    default:
      this.log("alexaModeController missing mode", action, message.directive.payload.mode);
      var e = new Error("alexaModeController missing mode " + action + " " + message.directive.payload);
      response = alexaMessages.alexaResponse(message, "", e);
      response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
      callback(e, response);
      return;
  }
  var body = {
    "characteristics": [{
      "aid": haAction.aid,
      "iid": haAction.iid,
      "value": value
    }]
  };
  homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
    if (err) {
      this.log.error(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
    } else if (status) {
      this.log.warn(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    } else {
      this.log(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    }
    var response = alexaMessages.alexaResponse(message, status, err);
    callback(err, response);
  }.bind(this));
}

function alexaLockController(message, callback) {
  const action = message.directive.header.name;
  var response;
  try {
    var haAction = JSON.parse(message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaLockController missing action", action, e.message, message.directive.endpoint.cookie);
    response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }
  var body = {
    "characteristics": [{
      "aid": haAction.aid,
      "iid": haAction.iid,
      "value": haAction.value
    }]
  };
  homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
    if (err) {
      this.log.error(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
    } else if (status) {
      this.log.warn(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    } else {
      this.log(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    }
    var response = alexaMessages.alexaResponse(message, status, err);
    callback(err, response);
  }.bind(this));
}

// A camera message for the debug log: its header and payload, with any SDP (offer or answer) written out line by line
// so the ICE candidates (addresses, ports, types) can be read.
function describeCameraMessage(header, payload) {
  const sdp = payload && (payload.offer || payload.answer);
  const rest = Object.assign({}, payload);
  delete rest.offer;
  delete rest.answer;
  const lines = [
    "  header: " + JSON.stringify({ namespace: header.namespace, name: header.name, correlationToken: header.correlationToken }),
    "  payload: " + JSON.stringify(rest),
  ];
  if (sdp && typeof sdp.value === "string") {
    lines.push("  " + (payload.offer ? "offer" : "answer") + " SDP:");
    sdp.value.split(/\r?\n/).filter(Boolean).forEach(line => lines.push("    " + line));
  }
  return "\n" + lines.join("\n");
}

function cameraFormName(camera) {
  return camera.form === "tiers"
    ? "iOS 27 form (Multi-Tier RTP Stream Management): HEVC converted to H.264"
    : "classic form (RTP Stream Management): H.264 passed through";
}

function getCameraSessions(options) {
  if (!cameraSessions) {
    cameraSessions = new CameraSessions({
      log: options.log,
      createBridge: function (context) {
        return cameraUtils.createBridge(Object.assign({ options: { talkback: context.camera.speaker } }, context));
      },
      createStream: async function (camera) {
        const instance = homebridge.mdnsCache()[camera.deviceID];
        if (!instance) {
          throw new CameraError('ENDPOINT_UNREACHABLE', 'can\'t reach the camera\'s Homebridge: it may be stopped, or not running in insecure mode (-I)',
            'Homebridge ' + camera.deviceID + ' is not in the discovered instances');
        }
        return cameraUtils.createStream({ host: instance.host, port: instance.port, pin: options.pin, camera: camera }); // iOS 27 form, or classic
      }
    });
  }
  return cameraSessions;
}

function alexaRTCSessionController(message, callback) {
  const action = message.directive.header.name;
  const endpointId = message.directive.endpoint.endpointId;
  const payload = message.directive.payload || {};
  const sessions = getCameraSessions(this);
  var camera, work, eventName;
  try {
    camera = JSON.parse(message.directive.endpoint.cookie["Camera"]);
  } catch (e) {
    this.log.error("alexaRTCSessionController missing camera cookie", endpointId, e.message);
    callback(e, alexaMessages.alexaErrorResponse(message, "INVALID_VALUE", "Endpoint is not a camera"));
    return;
  }
  switch (action) {
    case "InitiateSessionWithOffer":
      eventName = "AnswerGeneratedForSession";
      if (!payload.offer || payload.offer.format !== "SDP") {
        work = Promise.reject(new CameraError("INVALID_DIRECTIVE", "Offer must be SDP"));
      } else {
        work = sessions.initiate({ sessionId: payload.sessionId, endpointId: endpointId, camera: camera, offer: payload.offer.value })
          .then(answer => ({ "answer": { "format": "SDP", "value": answer } }));
      }
      break;
    case "SessionConnected":
      eventName = "SessionConnected";
      work = sessions.connected(payload.sessionId).then(() => ({ "sessionId": payload.sessionId }));
      break;
    case "SessionDisconnected":
      eventName = "SessionDisconnected";
      work = sessions.end(payload.sessionId).then(() => ({ "sessionId": payload.sessionId }));
      break;
    default:
      work = Promise.reject(new CameraError("INVALID_DIRECTIVE", "Unsupported directive " + action));
  }
  // Cookies from before the camera name was added name the camera by its Homebridge and accessory instead
  const cameraName = (camera.name || camera.deviceID + " accessory " + camera.aid) + " camera";
  debugCamera("%s: %s, %s", cameraName, action, cameraFormName(camera));
  debugMessages("%s: %s from Alexa%s", cameraName, action, describeCameraMessage(message.directive.header, payload));
  work.then(function (response) {
    this.log(cameraName + ":", action);
    const reply = alexaMessages.alexaEventResponse(message, "Alexa.RTCSessionController", eventName, response);
    debugMessages("%s: %s to Alexa%s", cameraName, eventName, describeCameraMessage(reply.event.header, reply.event.payload));
    callback(null, reply);
  }.bind(this), function (err) {
    // What HAP-NodeJS or the network said first, then what we make of it
    this.log.error(cameraName + ":", action, "failed:", err.raw || err.message);
    if (err.raw) {
      this.log.error(cameraName + ":", err.message);
    }
    const reply = alexaMessages.alexaErrorResponse(message, err.type || "ENDPOINT_UNREACHABLE", err.message);
    debugMessages("%s: ErrorResponse to Alexa%s", cameraName, describeCameraMessage(reply.event.header, reply.event.payload));
    callback(err, reply);
  }.bind(this));
}

function alexaChannelController(message, callback) {
  // debug("Directive", JSON.stringify(message));
  /* = Version 1.0
  var action = message.directive.header.name;
  try {
    var haAction = JSON.parse(message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaChannelController missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  } */

  switch (message.directive.header.name) {
    case "ChangeChannel":
      break;
    default:
      this.log("alexaChannelController missing action", message.directive.header.name);
      var response = alexaMessages.alexaResponse(message, "", new Error("alexaChannelController missing action"));
      response.event.payload.type = "INVALID_DIRECTIVE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
      callback(new Error("Error:"), response);
      return;
  }

  var channel;
  if (message.directive.payload.channel.number) {
    channel = message.directive.payload.channel.number;
  } else if (message.directive.payload.channelMetadata.name) {
    channel = message.directive.payload.channelMetadata.name;
  } else {
    var e = new Error("ERROR: alexaChannelController missing channel", message.directive.endpoint.payload);
    this.log(e.message);
    response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_DIRECTIVE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }
  try {
    var haAction = JSON.parse(message.directive.endpoint.cookie[channel.toUpperCase()]);
  } catch (e) {
    this.log("alexaChannelController invalid station", channel, e.message, message.directive.endpoint.cookie);
    response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "VALUE_OUT_OF_RANGE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }

  var body = {
    characteristics: [{
      aid: haAction.aid,
      iid: haAction.iid,
      value: haAction.value
    }]
  };

  // debug("alexaChannelController", JSON.stringify(message), JSON.stringify(body));

  homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
    if (err) {
      this.log.error(message.directive.header.namespace, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
    } else if (status) {
      this.log.warn(message.directive.header.namespace, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    } else {
      this.log(message.directive.header.namespace, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    }
    var response = alexaMessages.alexaResponse(message, status, err);
    callback(err, response);
  }.bind(this));
}

async function alexaThermostatController(message, callback) {
  // debug("alexaThermostatController", JSON.stringify(message));
  let action = message.directive.header.name;
  const payloads = message.directive.payload;
  var haAction;
  // directive.header.name = SetThermostatMode, SetTargetTemperature
  switch (action) {
    case "SetThermostatMode":
      try {
        var mode = message.directive.payload.thermostatMode.value;
        haAction = JSON.parse(message.directive.endpoint.cookie["thermostatMode" + mode]);
      } catch (e) {
        this.log("alexaThermostatController missing action", "thermostatMode" + mode, e.message, message.directive.endpoint.cookie);
        var response = alexaMessages.alexaResponse(message, "", e);
        response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
        callback(e, response);
        return;
      }
      var body = {
        "characteristics": [{
          "aid": haAction.aid,
          "iid": haAction.iid,
          "value": haAction.value
        }]
      };
      if (haAction.activeIid !== undefined) { // A Heater Cooler also needs to be turned on
        body.characteristics.unshift({
          "aid": haAction.aid,
          "iid": haAction.activeIid,
          "value": 1
        });
      }
      homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
        this.log("SetThermostatMode", mode, haAction.deviceID, status, err);
        var response = alexaMessages.alexaResponse(message, status, err);
        callback(err, response);
      }.bind(this));
      break;
    case "SetTargetTemperature":
      // targetSetpoint, lowerSetpoint, upperSetpoint
      // debug("alexaThermostatController - SetTargetTemperature", JSON.stringify(payloads));
      var characteristics = [];
      for (const index in payloads) {
        try {
          if (message.directive.endpoint.cookie[index]) {
            haAction = JSON.parse(message.directive.endpoint.cookie[index]);
          } else {
            if (index === "targetSetpoint" && (message.directive.endpoint.cookie['lowerSetpoint'] || message.directive.endpoint.cookie['upperSetpoint'])) {
              let mode = await retriveThermostatMode(message.directive.endpoint.cookie['ReportState']);
              if (mode === 1) {
                // Mode is Heat
                haAction = JSON.parse(message.directive.endpoint.cookie['lowerSetpoint']);
                action += '-Heat';
              } else if (mode === 2) {
                // Mode is Cool
                haAction = JSON.parse(message.directive.endpoint.cookie['upperSetpoint']);
                action += '-Cool';
              } else {
                throw new Error('Thermostat Mode is not Heat or Cool');
              }
            } else {
              throw new Error('missing action');
            }
          }
          debug("alexaThermostatController - haAction", JSON.stringify(haAction));
        } catch (e) {
          //         debug("alexaThermostatController ERROR: '%s' Action: '%s' ", e.message, index, message.directive.endpoint.cookie);
          this.log("alexaThermostatController ERROR: '%s' Action: '%s' ", e.message, index, message.directive.endpoint.cookie);
          let response = alexaMessages.alexaResponse(message, "", e);
          response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
          callback(e, response);
          return;
        }
        var value = payloads[index].value;
        if (payloads[index].scale === "FAHRENHEIT") {
          value = (value - 32) * 5 / 9;
        }
        characteristics.push({
          "aid": haAction.aid,
          "iid": haAction.iid,
          "value": value
        });
      }

      // debug("alexaThermostatController - characteristics", JSON.stringify(characteristics));
      body = {
        "characteristics": characteristics
      };
      homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
        if (err) {
          this.log.error(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
        } else if (status) {
          this.log.warn(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
        } else {
          this.log(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
        }
        var response = alexaMessages.alexaResponse(message, status, err);
        callback(err, response);
      }.bind(this));
      break;
    // case "AdjustTargetTemperature":
    // Future expansion
    default:
      var err = {
        message: "Unknown action" + action
      };
      response = alexaMessages.alexaResponse(message, "", err);
      response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
      callback(err, response);
  }
}


async function retriveThermostatMode(reportState) {
  var mode = JSON.parse(reportState);

  const foundObject = mode.find(obj => obj.interface === "Alexa.ThermostatControllerthermostatMode");
  var body = "?id=" + foundObject.aid + "." + foundObject.iid;
  var result = await promisifiedHAPstatusByDeviceID(foundObject.deviceID, body);
  return result.characteristics[0].value;
}

// Wrap the HAPstatusByDeviceID function with async/await
function promisifiedHAPstatusByDeviceID(deviceID, body) {
  return new Promise((resolve, reject) => {
    homebridge.HAPstatusByDeviceID(deviceID, body, (error, result) => {
      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    });
  });
}

function alexaColorController(message, callback) {
  var action = message.directive.header.name;
  try {
    var haAction = JSON.parse(message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaColorController missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }
  debug("action", haAction, message.directive.payload);
  var body = {
    "characteristics": [{
      "aid": haAction.on.aid,
      "iid": haAction.on.iid,
      "value": 1
    }]
  };
  const color = message.directive.payload.color;
  const isWhite = color.saturation <= 0.05;
  const whiteCookie = message.directive.endpoint.cookie["SetColorTemperature"];
  if (isWhite && whiteCookie) {
    // The light has real white LEDs, so use them
    const white = JSON.parse(whiteCookie);
    body.characteristics.push({ "aid": white.aid, "iid": white.iid, "value": clampMireds(NEUTRAL_WHITE, white) });
  } else {
    if (!isWhite) { // Setting a hue puts some lights back into color mode
      body.characteristics.push({ "aid": haAction.hue.aid, "iid": haAction.hue.iid, "value": color.hue });
    }
    body.characteristics.push({ "aid": haAction.saturation.aid, "iid": haAction.saturation.iid, "value": isWhite ? 0 : color.saturation * 100 });
  }
  debug("color HB command", body);
  homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
    if (err) {
      this.log.error(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
    } else if (status) {
      this.log.warn(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    } else {
      this.log(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
    }
    var response = alexaMessages.alexaResponse(message, status, err);
    callback(err, response);
  }.bind(this));
}

function alexaRangeController(message, callback) {
  // debug(JSON.stringify(message, null, 2));
  var action = message.directive.header.name;
  var rangeLevel, haAction;
  try {
    haAction = JSON.parse(message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaRangeController missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }

  switch (action.toLowerCase()) {
    case "adjustrangevalue":
      // Need to get current value prior to dimming
      getCurrentValue(haAction, function (err, currentValue) {
        this.log("RangeController-get", action, haAction.deviceID, currentValue, err);
        if (err) {
          callback(err, alexaMessages.alexaResponse(message, "", err));
          return;
        }

        var rangeValueDelta = message.directive.payload.rangeValueDelta;
        rangeLevel = currentValue + rangeValueDelta > 100 ? 100 : currentValue + rangeValueDelta;
        rangeLevel = rangeLevel < 0 ? 0 : rangeLevel;
        rangeLevel = (rangeLevel >= 0 && rangeLevel <= 100) ? rangeLevel : 0;
        var body = {
          "characteristics": [{
            "aid": haAction.aid,
            "iid": haAction.iid,
            "value": rangeLevel
          }]
        };
        homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
          this.log("RangeController-set", action, haAction.deviceID, status, body, err);
          var response = alexaMessages.alexaResponse(message, status, err, rangeLevel);
          callback(err, response);
        }.bind(this));
      }.bind(this));
      break;
    case "setrangevalue":
      // No need to do anything
      var rangeValue = message.directive.payload.rangeValue;
      var body = {
        "characteristics": [{
          "aid": haAction.aid,
          "iid": haAction.iid,
          "value": rangeValue
        }]
      };
      homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
        if (err) {
          this.log.error(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
        } else if (status) {
          this.log.warn(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
        } else {
          this.log(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
        }
        var response = alexaMessages.alexaResponse(message, status, err, rangeValue);
        callback(err, response);
      }.bind(this));
      break;
    default: {
      var e = new Error("ERROR: alexaRangeController missing " + action);
      this.log(e.message, message.directive.endpoint.cookie);
      const response = alexaMessages.alexaResponse(message, "", e);
      response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
      callback(e, response);
    }
  }
}

function alexaPowerLevelController(message, callback) {
  // debug(JSON.stringify(message, null, 2));
  var action = message.directive.header.name;
  var powerLevel, haAction, turnOn;
  try {
    haAction = JSON.parse(message.directive.endpoint.cookie[action]);
    // Issue a seperate turn on for brightness only ( workaround for hue concern )
    if (message.directive.endpoint.cookie["BrightnessTurnOn"] && message.directive.endpoint.cookie["TurnOn"]) {
      turnOn = JSON.parse(message.directive.endpoint.cookie["TurnOn"]);
    }
  } catch (e) {
    this.log("alexaPowerLevelController missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }

  switch (action.toLowerCase()) {
    case "adjustpowerlevel":
      // Need to get current value prior to dimming
      getCurrentValue(haAction, function (err, currentValue) {
        this.log("PowerLevelController-get", action, haAction.deviceID, currentValue, err);
        if (err) {
          callback(err, alexaMessages.alexaResponse(message, "", err));
          return;
        }

        var powerLevelDelta = message.directive.payload.powerLevelDelta;
        powerLevel = currentValue + powerLevelDelta > 100 ? 100 : currentValue + powerLevelDelta;
        powerLevel = powerLevel < 0 ? 0 : powerLevel;
        var body = {
          "characteristics": [{
            "aid": haAction.aid,
            "iid": haAction.iid,
            "value": powerLevel
          }]
        };
        if (turnOn) {
          body.characteristics.push({
            "aid": turnOn.aid,
            "iid": turnOn.iid,
            "value": turnOn.value
          });
        }
        homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
          this.log("PowerLevelController-set", action, haAction.deviceID, status, body, err);
          var response = alexaMessages.alexaResponse(message, status, err, powerLevel);
          callback(err, response);
        }.bind(this));
      }.bind(this));
      break;
    case "setpowerlevel":
      // No need to do anything
      powerLevel = message.directive.payload.powerLevel;
      var body = {
        "characteristics": [{
          "aid": haAction.aid,
          "iid": haAction.iid,
          "value": powerLevel
        }]
      };
      if (turnOn) {
        body.characteristics.push({
          "aid": turnOn.aid,
          "iid": turnOn.iid,
          "value": turnOn.value
        });
      }
      homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
        this.log("PowerLevelController", action, haAction.deviceID, status, body, err);
        var response = alexaMessages.alexaResponse(message, status, err, powerLevel);
        callback(err, response);
      }.bind(this));
      break;
  }
}

function alexaSpeaker(message, callback) {
  // debug(JSON.stringify(message, null, 2));
  var action = message.directive.header.name;
  var volume, haAction;
  try {
    haAction = JSON.parse(message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaSpeaker missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }

  switch (action.toLowerCase()) {
    case "adjustvolume":
      // Need to get current value prior to dimming
      getCurrentValue(haAction, function (err, currentValue) {
        this.log("Speaker-get", action, haAction.deviceID, currentValue, err);
        if (err) {
          callback(err, alexaMessages.alexaResponse(message, "", err));
          return;
        }

        var volumeDelta = message.directive.payload.volume;
        volume = currentValue + volumeDelta > 100 ? 100 : currentValue + volumeDelta;
        volume = volume < 0 ? 0 : volume;
        var body = {
          "characteristics": [{
            "aid": haAction.aid,
            "iid": haAction.iid,
            "value": volume
          }]
        };
        homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
          this.log("Speaker-set", action, haAction.deviceID, status, body, err);
          var response = alexaMessages.alexaResponse(message, status, err, volume);
          callback(err, response);
        }.bind(this));
      }.bind(this));
      break;
    case "setvolume":
      // No need to do anything
      volume = message.directive.payload.volume;
      var body = {
        "characteristics": [{
          "aid": haAction.aid,
          "iid": haAction.iid,
          "value": volume
        }]
      };
      homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
        this.log("Speaker", action, haAction.deviceID, status, body, err);
        var response = alexaMessages.alexaResponse(message, status, err, volume);
        callback(err, response);
      }.bind(this));
      break;
  }
}

function alexaStepSpeaker(message, callback) {
  // debug('alexaStepSpeaker', JSON.stringify(message, null, 2));
  var action = message.directive.header.name;
  var volume, haAction;
  try {
    // A speaker with both Volume and Volume Selector keeps the selector under StepAdjustVolume
    haAction = JSON.parse((action === "AdjustVolume" && message.directive.endpoint.cookie["StepAdjustVolume"]) || message.directive.endpoint.cookie[action]);
  } catch (e) {
    this.log("alexaStepSpeaker missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
    callback(e, response);
    return;
  }

  switch (action.toLowerCase()) {
    case "adjustvolume":
      // Characteristic.VolumeSelector.INCREMENT = 0;
      // Characteristic.VolumeSelector.DECREMENT = 1;
      volume = message.directive.payload.volumeSteps;
      var value = (volume > 0 ? 0 : 1);
      var body = {
        "characteristics": [{
          "aid": haAction.aid,
          "iid": haAction.iid,
          "value": value
        }]
      };
      homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
        this.log("StepSpeaker", action, haAction.deviceID, status, body, err);
        var response = alexaMessages.alexaResponse(message, status, err, volume);
        callback(err, response);
      }.bind(this));
      break;
    case "setmute": {
      // Characteristic.VolumeSelector.INCREMENT = 0;
      // Characteristic.VolumeSelector.DECREMENT = 1;
      const payload = message.directive.payload.mute;
      const body = {
        "characteristics": [{
          "aid": haAction.aid,
          "iid": haAction.iid,
          "value": !payload       // Alexa is opposite of HomeKit
        }]
      };
      homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
        this.log("StepSpeaker", action, haAction.deviceID, status, body, err);
        var response = alexaMessages.alexaResponse(message, status, err, volume);
        callback(err, response);
      }.bind(this));
      break;
    }
    default:
      this.log.error("Unhandled alexaStepSpeaker Directive", message.directive.header.name);
  }
}

function alexaMessage(message, callback) {
  switch (message.directive.header.name.toLowerCase()) {
    case "reportstate": // aka getStatus
      var action = message.directive.header.name;
      try {
        var reportState = JSON.parse(message.directive.endpoint.cookie[action]);
      } catch (e) {
        this.log("alexaMessage missing action", action, e.message, message.directive.endpoint.cookie);
        var response = alexaMessages.alexaResponse(message, "", e);
        response.event.payload.type = "INVALID_VALUE"; // The directive contains a value that is not valid for the target endpoint. For example, an invalid heating mode, channel, or program value.
        callback(e, response);
        return;
      }

      var statusArray = [];
      reportState.forEach(function (element) {
        if (!statusArray[element.deviceID]) {
          statusArray[element.deviceID] = {};
          statusArray[element.deviceID].body = "?id=";
          statusArray[element.deviceID].interface = "";
          statusArray[element.deviceID].deviceID = element.deviceID;
          statusArray[element.deviceID].spacer = "";
          statusArray[element.deviceID].elements = [];
        }
        switch (element.interface) {
          case "Alexa.ColorController":
            statusArray[element.deviceID].body = statusArray[element.deviceID].body + statusArray[element.deviceID].spacer + element.hue.aid + "." + element.hue.iid;
            statusArray[element.deviceID].interface = statusArray[element.deviceID].interface + statusArray[element.deviceID].spacer + element.interface;
            statusArray[element.deviceID].spacer = ",";
            statusArray[element.deviceID].body = statusArray[element.deviceID].body + statusArray[element.deviceID].spacer + element.saturation.aid + "." + element.saturation.iid;
            //            statusArray[element.deviceID].body = statusArray[element.deviceID].body + statusArray[element.deviceID].spacer + element.brightness.aid + "." + element.brightness.iid;  Fix for #446
            statusArray[element.deviceID].elements.push({
              interface: element.interface,
              hue: {
                aid: element.hue.aid,
                iid: element.hue.iid
              },
              saturation: {
                aid: element.saturation.aid,
                iid: element.saturation.iid
              },
              brightness: {
                aid: element.brightness.aid,
                iid: element.brightness.iid
              }
            });
            break;
          // case "Alexa.ThermostatControllerthermostatMode":
          // case "Alexa.ThermostatControllertargetSetpoint":
          default:

            var body = statusArray[element.deviceID].body + statusArray[element.deviceID].spacer;
            // debug("alexaMessage: %s != %s", body, statusArray[element.deviceID].spacer + element.aid + "." + element.iid + statusArray[element.deviceID].spacer);
            if (!body.includes(statusArray[element.deviceID].spacer + element.aid + "." + element.iid + statusArray[element.deviceID].spacer) && !body.includes("=" + element.aid + "." + element.iid + statusArray[element.deviceID].spacer)) {
              statusArray[element.deviceID].body = statusArray[element.deviceID].body + statusArray[element.deviceID].spacer + element.aid + "." + element.iid;
            }
            statusArray[element.deviceID].interface = statusArray[element.deviceID].interface + statusArray[element.deviceID].spacer + element.interface;
            statusArray[element.deviceID].spacer = ",";
            statusArray[element.deviceID].elements.push({
              interface: element.interface,
              aid: element.aid,
              iid: element.iid,
              closedValue: element.closedValue,
              activeIid: element.activeIid
            });
        }
      });

      // For performance HAP GET Characteristices supports getting multiple in one call
      // debug("alexaMessage - statusArray", statusArray);

      processStatusArray.call(this, statusArray, message).then(response => {
        debug("alexaMessage:Response:", JSON.stringify(response));
        callback(null, response);
      }).catch(err => {
        debug("alexaMessage:Error:", err.message);
        callback(alexaMessages.alexaStateResponse(err, message));
      });

      /*
      homebridge.HAPstatusByDeviceID(deviceID, body, function(err, status) {
        debug("reportState", action, deviceID, status, err);
        var response = alexaMessages.alexaStateResponse(message, reportState, status, err);
        debug("reportState", JSON.stringify(response));
        callback(err, response);
      });
      */
      break;

    default:
      this.log("Unhandled alexaMessage Directive", message.directive.header.name);
      response = {
        "event": {
          "header": {
            "name": "ErrorResponse",
            "namespace": "Alexa",
            "payloadVersion": "3",
            "messageId": message.directive.header.messageId,
            "correlationToken": message.directive.header.correlationToken,
          },
          "payload": {
            "endpoints": []
          }
        }
      };
      callback(new Error("Unhandled alexaMessage Directive"), response);
  }
}

async function processStatusArray(statusArray, message) {
  try {
    var messageArray = [];
    // debug("processStatusArray-1", JSON.stringify(message));
    for (let item in statusArray) {
      // debug("processStatusArray-item", statusArray[item]);
      messageArray.push(_HAPstatusByDeviceID(statusArray[item], message));
    }

    // debug("processStatusArray", messageArray);
    var resultArray = await Promise.all(messageArray);

    if (resultArray.flat().length === 0) {
      return (alexaMessages.alexaStateResponse(Error('No response from Homebridge'), message));
    } else {
      return (alexaMessages.alexaStateResponse(resultArray, message));
    }
  } catch (err) {
    // debug("processStatusArray", err.message);
    if (this.deviceCleanup) {
      reportDeviceError.call(this, message);
    }
    return (alexaMessages.alexaStateResponse(err, message));
  }
}

function _HAPstatusByDeviceID(statusObject) {
  // debug("_HAPstatusByDeviceID-1", JSON.stringify(statusObject));
  return new Promise((resolve, reject) => {
    homebridge.HAPstatusByDeviceID(statusObject.deviceID, statusObject.body, function (err, status) {
      if (err) {
        // debug("Error: _HAPstatusByDeviceID", err);
        reject(err);
      }
      const responseStatus = status?.characteristics.find(item => item.status !== 0)?.status;
      debug("_HAPstatusByDeviceID-2", statusObject.deviceID, status, responseStatus);
      if (status === undefined) {
        reject(Error('Homebridge Error: no device'));
      } else if (responseStatus !== -70402 && responseStatus !== undefined) {
        reject(Error('Homebridge Error: ' + responseStatus));
      } else {
        // debug("_HAPstatusByDeviceID-2", statusObject.deviceID, JSON.stringify(status));
        resolve(messages.stateToProperties(statusObject, status.characteristics));
      }
    });
  });
}

function alexaEvent(events) {
  debug("Events", JSON.stringify(events));
  // create alexa message
  events.forEach(function (event) {
    // debug('alexaEvent - event', event);
    var x = {
      'deviceID': event.deviceID,
      'aid': event.aid,
      'iid': event.iid
    };
    var device;

    // Partial fix for #441
    switch (event.status) {
      case true:
      case false:
      case 1:
      case 0:
        if (event.value !== undefined) {
          device = hbDevices.toEvents(JSON.stringify(x));
          // debug('alexaEvent - device', device);
          var message = alexaMessages.eventMessage(event, device);
          // debug('alexaEvent - message', message);

          // debug("message to be sent", JSON.stringify(message, null, 2));
          // fix for issue #186
          if (message && message.event.payload.change && message.event.payload.change.properties[0].value) {
            alexaLocal.alexaEvent(message);
          } else if (message && message.event.header.namespace === "Alexa.DoorbellEventSource") {
            alexaLocal.alexaPriorityEvent(message);
          } else {
            // debug("Event message not being sent", message);
          }
        } else {
          debug("Event message not being sent - no value", event);
        }
        break;
      default:
        debug("Event message not being sent - invalid state", event);
    }
  });
}

const pendingErrors = new Set();
let errorReportTimer = null;

// Alexa can ask for a discovery while a refresh is still collecting bridges, so only a finished refresh counts as a new one
function recordDiscovery(endpoints, isRefresh) {
  if (isRefresh) {
    recentEndpointIds = recentEndpointIds.concat(new Set()).slice(-CLEANUP_REFRESHES);
  }
  const latest = recentEndpointIds.at(-1);
  if (latest) {
    endpoints.forEach(endpoint => latest.add(endpoint.endpointId));
  }
}

// A bridge that is restarting or slow to answer is missing from a refresh, so one miss doesn't mean its devices are gone.
// If no refresh found anything, the problem is discovery and not the devices.
function isGone(endpointId) {
  return recentEndpointIds.length >= CLEANUP_REFRESHES
    && recentEndpointIds.some(ids => ids.size > 0)
    && !recentEndpointIds.some(ids => ids.has(endpointId));
}

/**
 * validateEndpoint - deviceCleanup check of an incoming directive's endpointId against the
 * endpoints from the last few refreshes. Endpoints that are gone are reported for deletion.
 *
 * @param  {object} message Alexa directive
 * @return {boolean}        true if the directive should be processed
 */
function validateEndpoint(message) {
  const endpointId = message?.directive?.endpoint?.endpointId;
  if (!this.deviceCleanup || !endpointId || !isGone(endpointId)) {
    return true;
  }
  this.log.warn("deviceCleanup: %s for unknown device '%s'", message.directive.header.name, Buffer.from(endpointId, 'base64').toString());
  reportDeviceError.call(this, message, "Unknown device");
  return false;
}

function reportDeviceError(message, reason = "Device not responding") {
  const endpointId = message.directive.endpoint.endpointId;

  // Homebridge had this device recently, or hasn't been up long enough to tell, so it may only be restarting
  if (!isGone(endpointId)) {
    debug("deviceCleanup: %s, but not missing for %s refreshes, no delete report", reason, CLEANUP_REFRESHES, endpointId);
    return;
  }

  // Add endpointId to the set, unless the set is already full
  if (pendingErrors.size >= 250) {
    this.log.error(`Error: ${reason}, too many pending delete reports, skipping`, endpointId);
  } else {
    this.log.error(`Error: ${reason}, scheduling delete report`, endpointId);
    pendingErrors.add(endpointId);
  }

  // Start a single timer if not already running
  if (!errorReportTimer) {
    errorReportTimer = setTimeout(() => {
      sendDeleteReport.call(this);
    }, 30000); // 30-second delay
  }
}

function sendDeleteReport() {
  // Check again, as a device may have come back since its report was scheduled
  const gone = Array.from(pendingErrors).filter(isGone);
  if (gone.length === 0) {
    pendingErrors.clear();
    errorReportTimer = null;
    return;
  }

  const endpoints = gone.map(id => ({ endpointId: id }));
  debug("sendDeleteReport", endpoints);
  try {
    alexaLocal.alexaEvent({
      "event": {
        "header": {
          "namespace": "Alexa.Discovery",
          "name": "DeleteReport",
          "messageId": messages.createMessageId(),
          "payloadVersion": "3"
        },
        "payload": {
          "endpoints": endpoints,
          "scope": {
            "type": "BearerToken",
            "token": "OAuth2.0 bearer token"
          }
        }
      }
    });
    this.log("sendDeleteReport - sent delete report for %s devices", endpoints.length);
  } catch (e) {
    this.log.error("sendDeleteReport error:", e);
  } finally {
    pendingErrors.clear();
    errorReportTimer = null; // Reset timer reference
  }
}

/*

Utility functions

*/

function _round(value, precision) {
  var multiplier = Math.pow(10, precision || 0);
  return Math.round(value * multiplier) / multiplier;
}
