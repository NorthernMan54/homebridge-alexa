var HAPNodeJSClient = require('hap-node-client').HAPNodeJSClient;
var Homebridges = require('./parse/Homebridges.js').Homebridges;
var alexaMessages = require('./alexaMessages.js');
var messages = require('./parse/messages');
var debug = require('debug')('alexaActions');
var alexaLocal = require('./alexaLocal.js');
const process = require('process');

var homebridge;
var hbDevices;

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
  destroy: destroy,
  setHomebridge: setHomebridge
};

function hapDiscovery(options) {
  homebridge = new HAPNodeJSClient(options);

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

function destroy() {
  if (homebridge && typeof homebridge.destroy === 'function') {
    homebridge.destroy();
  }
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

    // debug("RESPONSE", JSON.stringify(response, null, 2));

    response.event.payload.endpoints = checkDeviceList.call(this, response.event.payload.endpoints);
    response.event.payload.endpoints = removeLargeCookieEndpoints.call(this, response.event.payload.endpoints);
    response.event.payload.endpoints = removeDuplicateEndpoints.call(this, response.event.payload.endpoints);
    if (this.platform && this.platform.exportedEndpointIds) {
      this.platform.exportedEndpointIds.clear();
      for (const ep of (response.event.payload.endpoints || [])) {
        if (ep && ep.endpointId) this.platform.exportedEndpointIds.add(ep.endpointId);
      }
    }
    if (this.api && this.api.user && typeof this.api.user.storagePath === 'function') {
      try {
        const fsOut = require('fs');
        const pathOut = require('path');
        const outFile = pathOut.join(this.api.user.storagePath(), 'persist', 'alexa-outbound-inventory.json');
        fsOut.mkdirSync(pathOut.dirname(outFile), { recursive: true });
        const outItems = (response.event.payload.endpoints || []).map((ep) => ({
          id: ep.endpointId,
          name: ep.friendlyName,
          manufacturer: ep.manufacturerName || 'Homebridge',
          category: (Array.isArray(ep.displayCategories) && ep.displayCategories[0]) || 'OTHER',
          description: ep.description || ''
        }));
        fsOut.writeFileSync(outFile, JSON.stringify({ updatedAt: new Date().toISOString(), outbound: outItems }, null, 2));
      } catch {
        // Non-fatal UI outbound cache write
      }
    }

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

    if (response && response.event.payload.endpoints.length >= 1) {
      this._lastGoodEndpoints = response.event.payload.endpoints;
    } else if (response && Array.isArray(this._lastGoodEndpoints) && this._lastGoodEndpoints.length > 0 && process.uptime() > 60) {
      debug("Transient empty HAP mDNS refresh; retaining %s cached endpoints", this._lastGoodEndpoints.length);
      response.event.payload.endpoints = this._lastGoodEndpoints;
    }

    if (response && response.event.payload.endpoints.length < 1) {
      this.log.error("ERROR: HAP Discovery failed, please review config");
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

function verifyDeviceInList(deviceList, deviceName) {
  for (let i = 0, len = deviceList.length; i < len; i++) {
    if (deviceName === deviceList[i] || deviceName.match(new RegExp(deviceList[i]))) return true;
  }
  return false;
}

function _lookupMiredBounds(haAction) {
  var minMired = (haAction && typeof haAction.minValue === "number") ? haAction.minValue : null;
  var maxMired = (haAction && typeof haAction.maxValue === "number") ? haAction.maxValue : null;
  var resolvedIid = (haAction && haAction.iid) ? haAction.iid : null;

  if (hbDevices && Array.isArray(hbDevices.homebridges)) {
    try {
      for (var h = 0; h < hbDevices.homebridges.length; h++) {
        var hb = hbDevices.homebridges[h];
        if (!hb || hb.deviceID !== haAction.deviceID || !Array.isArray(hb.accessories)) continue;
        for (var a = 0; a < hb.accessories.length; a++) {
          var acc = hb.accessories[a];
          if (!acc || acc.aid !== haAction.aid || !acc.services) continue;
          var svcs = Array.isArray(acc.services) ? acc.services : Object.values(acc.services);
          for (var s = 0; s < svcs.length; s++) {
            var svc = svcs[s];
            if (!svc || !svc.characteristics) continue;
            var chars = Object.values(svc.characteristics);
            var exactMatch = null;
            var descMatch = null;
            for (var c = 0; c < chars.length; c++) {
              var ch = chars[c];
              if (!ch) continue;
              if (ch.iid === haAction.iid && (ch.description === "Color Temperature" || ch.type === "000000CE")) {
                exactMatch = ch;
              } else if (ch.description === "Color Temperature" || ch.type === "000000CE") {
                descMatch = ch;
              }
            }
            var targetCh = exactMatch || descMatch;
            if (targetCh) {
              resolvedIid = targetCh.iid;
              if (minMired === null && typeof targetCh.minValue === "number") minMired = targetCh.minValue;
              if (maxMired === null && typeof targetCh.maxValue === "number") maxMired = targetCh.maxValue;
            }
          }
        }
      }
    } catch (_) {}
  }

  return {
    iid: resolvedIid,
    min: (minMired !== null) ? minMired : 140,
    max: (maxMired !== null) ? maxMired : 500,
    hasExplicitBounds: (minMired !== null || maxMired !== null)
  };
}

function _hasHapOutOfRangeError(err, status) {
  var raw = "";
  try { raw = JSON.stringify(status || "") + " " + String(err || ""); } catch (_) {}
  return raw.indexOf("-70409") !== -1 || raw.indexOf("-70404") !== -1 || raw.indexOf("-70410") !== -1;
}

function alexaColorTemperatureController(message, callback) {
  var action = message.directive.header.name;
  var colorTemperature;
  var turnOn = null;

  try {
    var haAction = JSON.parse(message.directive.endpoint.cookie[action]);
    if (message.directive.endpoint.cookie && message.directive.endpoint.cookie["TurnOn"]) {
      turnOn = JSON.parse(message.directive.endpoint.cookie["TurnOn"]);
    }
  } catch (e) {
    this.log("alexaColorTemperatureController missing action", action, e.message, message.directive.endpoint.cookie);
    var response = alexaMessages.alexaResponse(message, "", e);
    response.event.payload.type = "INVALID_VALUE";
    callback(e, response);
    return;
  }

  var bounds = _lookupMiredBounds(haAction);
  var minMired = bounds.min;
  var maxMired = bounds.max;
  if (bounds.iid) haAction.iid = bounds.iid;

  switch (action.toLowerCase()) {
    case "decreasecolortemperature":
    case "increasecolortemperature":
      homebridge.HAPstatusByDeviceID(haAction.deviceID, "?id=" + haAction.aid + "." + haAction.iid, function (err, status) {
        this.log("ColorTemperatureController-get", action, haAction.deviceID, status, err);

        var colorTemperatureDelta = (action.toLowerCase() === "increasecolortemperature") ? -40 : 40;
        var currentMired = (status && status.characteristics && status.characteristics[0] && typeof status.characteristics[0].value === "number")
          ? status.characteristics[0].value
          : 250;
        colorTemperature = currentMired + colorTemperatureDelta;
        if (colorTemperature > maxMired) colorTemperature = maxMired;
        if (colorTemperature < minMired) colorTemperature = minMired;

        var chars = [];
        if (turnOn && turnOn.aid && turnOn.iid) {
          chars.push({ "aid": turnOn.aid, "iid": turnOn.iid, "value": 1 });
        }
        chars.push({ "aid": haAction.aid, "iid": haAction.iid, "value": colorTemperature });

        var body = { "characteristics": chars };
        homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(body), function (err, status) {
          this.log("ColorTemperatureController-change", action, haAction.deviceID, status, body, err);
          var response = alexaMessages.alexaResponse(message, status, err, _round(1000000 / colorTemperature));
          callback(err, response);
        }.bind(this));
      }.bind(this));
      break;

    case "setcolortemperature":
      var targetKelvin = Number(message.directive.payload.colorTemperatureInKelvin) || 4000;
      colorTemperature = _round(1000000 / targetKelvin);
      if (colorTemperature > maxMired) colorTemperature = maxMired;
      if (colorTemperature < minMired) colorTemperature = minMired;

      var buildSetBody = function (miredVal) {
        var setChars = [];
        if (turnOn && turnOn.aid && turnOn.iid) {
          setChars.push({ "aid": turnOn.aid, "iid": turnOn.iid, "value": 1 });
        }
        // Write ColorTemperature only (do NOT also write Saturation=0, which triggers a competing HSB onSet race!)
        setChars.push({ "aid": haAction.aid, "iid": haAction.iid, "value": miredVal });
        return { "characteristics": setChars };
      };

      var finishCtResponse = function (err, status) {
        if (err) {
          this.log.error(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""), (err ? "ERROR: " + err : ""));
        } else if (status) {
          this.log.warn(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
        } else {
          this.log(message.directive.header.namespace, action, haAction.deviceID, message.directive.endpoint.endpointId, (status ? status : ""));
        }
        var response = alexaMessages.alexaResponse(message, status, err, message.directive.payload.colorTemperatureInKelvin);
        callback(err, response);
      }.bind(this);

      homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(buildSetBody(colorTemperature)), function (err, status) {
        // Fallback auto-clamp to standard 2700K..6500K (153..370 mireds) if a pre-cached cloud cookie hit HAP -70409 out-of-range
        if ((err || status) && !bounds.hasExplicitBounds && (colorTemperature > 370 || colorTemperature < 153) && _hasHapOutOfRangeError(err, status)) {
          var safeMired = Math.max(153, Math.min(370, colorTemperature));
          homebridge.HAPcontrolByDeviceID(haAction.deviceID, JSON.stringify(buildSetBody(safeMired)), finishCtResponse);
          return;
        }
        finishCtResponse(err, status);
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
    response.event.payload.type = "INVALID_VALUE";
    callback(e, response);
    return;
  }
  debug("action", haAction, message.directive.payload);

  var satPct = Number(message.directive.payload.color.saturation) * 100;
  var hueDeg = Number(message.directive.payload.color.hue) || 0;
  var characteristics = [{
    "aid": haAction.on.aid,
    "iid": haAction.on.iid,
    "value": 1
  }];

  // When Alexa sends SetColor with saturation ~ 0 ("Alexa, set <light> to White"):
  // 1. Do NOT write Hue=0 (writing Hue forces RGB controllers back into red/color mode 50ms after white!).
  // 2. If the endpoint also supports ColorTemperature (RGB+CCT bulb), engage true hardware CCT white (4000K / 250 mireds, clamped).
  var ctAction = null;
  if (satPct <= 5 && message.directive.endpoint.cookie && message.directive.endpoint.cookie["SetColorTemperature"]) {
    try {
      ctAction = JSON.parse(message.directive.endpoint.cookie["SetColorTemperature"]);
    } catch (_) {}
  }

  if (satPct <= 5 && ctAction && ctAction.aid && ctAction.iid) {
    var ctBounds = _lookupMiredBounds(ctAction);
    var minM = ctBounds.min;
    var maxM = ctBounds.max;
    if (ctBounds.iid) ctAction.iid = ctBounds.iid;
    var neutralWhiteMired = Math.max(minM, Math.min(maxM, 250));
    characteristics.push({
      "aid": ctAction.aid,
      "iid": ctAction.iid,
      "value": neutralWhiteMired
    });
  } else if (satPct <= 5) {
    // RGBW / RGB bulb without ColorTemperature: write Saturation=0 only (omit Hue=0 to prevent RGB mode bounce)
    characteristics.push({
      "aid": haAction.saturation.aid,
      "iid": haAction.saturation.iid,
      "value": 0
    });
  } else {
    characteristics.push({
      "aid": haAction.hue.aid,
      "iid": haAction.hue.iid,
      "value": hueDeg
    });
    characteristics.push({
      "aid": haAction.saturation.aid,
      "iid": haAction.saturation.iid,
      "value": satPct
    });
  }

  var body = { "characteristics": characteristics };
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
      homebridge.HAPstatusByDeviceID(haAction.deviceID, "?id=" + haAction.aid + "." + haAction.iid, function (err, status) {
        this.log("RangeController-get", action, haAction.deviceID, status, err);

        var rangeValueDelta = message.directive.payload.rangeValueDelta;
        rangeLevel = status.characteristics[0].value + rangeValueDelta > 100 ? 100 : status.characteristics[0].value + rangeValueDelta;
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
      homebridge.HAPstatusByDeviceID(haAction.deviceID, "?id=" + haAction.aid + "." + haAction.iid, function (err, status) {
        this.log("PowerLevelController-get", action, haAction.deviceID, status, err);

        var powerLevelDelta = message.directive.payload.powerLevelDelta;
        powerLevel = status.characteristics[0].value + powerLevelDelta > 100 ? 100 : status.characteristics[0].value + powerLevelDelta;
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
      homebridge.HAPstatusByDeviceID(haAction.deviceID, "?id=" + haAction.aid + "." + haAction.iid, function (err, status) {
        this.log("Speaker-get", action, haAction.deviceID, status, err);

        if (!err) {
          var volumeDelta = message.directive.payload.volume;
          volume = status.characteristics[0].value + volumeDelta > 100 ? 100 : status.characteristics[0].value + volumeDelta;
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
            return;
          }.bind(this));
        } else {
          callback(err);
        }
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
    haAction = JSON.parse(message.directive.endpoint.cookie[action]);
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
              iid: element.iid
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

    if (resultArray[0].length === 0) {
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

function reportDeviceError(message) {
  const endpointId = message.directive.endpoint.endpointId;

  // Add endpointId to the set, unless the set is already full
  if (pendingErrors.size >= 250) {
    this.log.error("Error: Device not responding, too many pending delete reports, skipping", endpointId);
  } else {
    this.log.error("Error: Device not responding, scheduling delete report", endpointId);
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
  if (pendingErrors.size === 0) return;

  const endpoints = Array.from(pendingErrors).map(id => ({ endpointId: id }));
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
