var debug = require('debug')('alexa:Messages');

module.exports = {
  lookupCapabilities: lookupCapabilities, // Dup
  normalizeName: normalizeName,
  lookupDisplayCategory: lookupDisplayCategory, // Dup
  reportState: reportState,
  doorReportState: doorReportState,
  cookie: cookie,
  cookieV: cookieV,
  isValidValue: isValidValue,
  REWIND: 0, // Characteristic.RemoteKey.REWIND
  isAppleTV: isAppleTV,
  isYamaha: isYamaha,
  atvButton: atvButton,
  playbackNameTranslate: playbackNameTranslate,
  mergeCookies: mergeCookies,
  mergeInputCookies: mergeInputCookies,
  mergeCapabilities: mergeCapabilities,
  stateToProperties: stateToProperties,
  createMessageId: createMessageId,
  round: round,
  combine: combine,
  channel: channel,
  inputs: inputs,
  checkEventDeviceList: checkEventDeviceList
};

function createMessageId() {
  var d = new Date().getTime();

  var uuid = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,
    function (c) {
      var r = (d + Math.random() * 16) % 16 | 0;
      d = Math.floor(d / 16);
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });

  return uuid;
}

/* statusObject {
  body: '?id=101.10,101.11',
  interface: 'Alexa.PowerController,Alexa.PowerLevelController',
  deviceID: 'CC:22:3D:E3:CE:30',
  spacer: ',',
  elements: [{ interface: Alexa.PowerController, aid: 101, iid: 10}, {interface: Alexa.PowerLevelController, aid: 101, iid: 11}]
}
  hbResponse [
    { aid: 101, iid: 11, value: 100 },
    { aid: 101, iid: 10, value: false }
  ]
*/
function connectivity(value, now) {
  return {
    "namespace": "Alexa.EndpointHealth",
    "name": "connectivity",
    "value": {
      "value": value
    },
    "timeOfSample": now.toISOString(),
    "uncertaintyInMilliseconds": 500
  };
}

function stateToProperties(statusObject, hbResponse) {
  var properties = [];
  var now = new Date();
  // debug("stateToProperties - hbResponse", hbResponse);
  // Convert each individual HAP hbResponse to Alexa Format
  statusObject.elements.forEach((element, i) => {
    // debug("stateToProperties - element", element, _getValue(element, hbResponse, i).status);

    if (_isUnknown(element, hbResponse)) {
      debug("No value from Homebridge, leaving it out of the state report", element);
    } else if (_getValue(element, hbResponse, i).status === 0 || _getValue(element, hbResponse, i).status === undefined) {

      switch (element.interface.toLowerCase()) {
        case "alexa.speaker":
          properties.push({
            "namespace": "Alexa.Speaker",
            "name": "volume",
            "value": round(_getValue(element, hbResponse, i).value),
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          properties.push({
            "namespace": "Alexa.Speaker",
            "name": "muted",
            "value": false,
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.stepspeaker":
          // No response needed
          break;
        case "alexa.powercontroller":
          properties.push({
            "namespace": "Alexa.PowerController",
            "name": "powerState",
            "value": _isOn(element, _getValue(element, hbResponse, i).value) ? "ON" : "OFF",
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.powerlevelcontroller":
          properties.push({
            "namespace": "Alexa.PowerLevelController",
            "name": "powerLevel",
            "value": round(_getValue(element, hbResponse, i).value),
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.rangecontroller":
          properties.push({
            "namespace": "Alexa.RangeController",
            "name": "rangeValue",
            "value": round(_getValue(element, hbResponse, i).value),
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.modecontroller":
          properties.push({
            "namespace": "Alexa.ModeController",
            "instance": "GarageDoor.Position",
            "name": "mode",
            "value": _getValue(element, hbResponse, i).value ? "Position.Down" : "Position.Up",
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.colortemperaturecontroller":
          properties.push({
            "namespace": "Alexa.ColorTemperatureController",
            "name": "colorTemperatureInKelvin",
            "value": round(1000000 / _getValue(element, hbResponse, i).value),
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.colorcontroller":
          properties.push({
            "namespace": "Alexa.ColorController",
            "name": "color",
            "value": _getValue(element, hbResponse, i).value,
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.temperaturesensor":
          properties.push({
            "namespace": "Alexa.TemperatureSensor",
            "name": "temperature",
            "value": {
              "value": round(_getValue(element, hbResponse, i).value, 1),
              "scale": "CELSIUS"
            },
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.contactsensor":
          properties.push({
            "namespace": "Alexa.ContactSensor",
            "name": "detectionState",
            "value": _isOn(element, _getValue(element, hbResponse, i).value) ? "DETECTED" : "NOT_DETECTED",
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.motionsensor":
          properties.push({
            "namespace": "Alexa.MotionSensor",
            "name": "detectionState",
            "value": _getValue(element, hbResponse, i).value ? "DETECTED" : "NOT_DETECTED",
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.doorbelleventsource":
          properties.push({
            "namespace": "Alexa.DoorbellEventSource",
            "name": "detectionState",
            "value": _getValue(element, hbResponse, i).value ? "DETECTED" : "NOT_DETECTED",
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        // Characteristic.LockCurrentState.UNSECURED = 0;
        // Characteristic.LockCurrentState.SECURED = 1;
        // Characteristic.LockCurrentState.JAMMED = 2;
        // Characteristic.LockCurrentState.UNKNOWN = 3;
        case "alexa.lockcontroller":
          properties.push({
            "namespace": "Alexa.LockController",
            "name": "lockState",
            "value": _lockState(_getValue(element, hbResponse, i).value),
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.thermostatcontrollertargetsetpoint":
          properties.push({
            namespace: "Alexa.ThermostatController",
            name: "targetSetpoint",
            value: {
              value: _getValue(element, hbResponse, i).value,
              scale: "CELSIUS"
            },
            timeOfSample: now.toISOString(),
            uncertaintyInMilliseconds: 500
          });
          break;
        case "alexa.thermostatcontrollerlowersetpoint":
          properties.push({
            "namespace": "Alexa.ThermostatController",
            "name": "lowerSetpoint",
            "value": {
              "value": _getValue(element, hbResponse, i).value,
              "scale": "CELSIUS"
            },
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.thermostatcontrolleruppersetpoint":
          properties.push({
            "namespace": "Alexa.ThermostatController",
            "name": "upperSetpoint",
            "value": {
              "value": _getValue(element, hbResponse, i).value,
              "scale": "CELSIUS"
            },
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          break;
        case "alexa.thermostatcontrollerthermostatmode": {
          const mode = element.activeIid === undefined
            ? _getThermoMode(_getValue(element, hbResponse, i).value)
            : _getHeaterCoolerMode(_getValue(element, hbResponse, i).value, _getHBValue({ aid: element.aid, iid: element.activeIid }, hbResponse).value);
          properties.push({
            "namespace": "Alexa.ThermostatController",
            "name": "thermostatMode",
            "value": mode,
            "timeOfSample": now.toISOString(),
            "uncertaintyInMilliseconds": 500
          });
          if (!statusObject.elements.find(x => x.interface.toLowerCase() === "alexa.powercontroller")) {
            properties.push({
              "namespace": "Alexa.PowerController",
              "name": "powerState",
              "value": mode === "OFF" ? "OFF" : "ON",
              "timeOfSample": now.toISOString(),
              "uncertaintyInMilliseconds": 500
            });
          }
          break;
        }
        case "alexa.endpointhealth": { // A camera whose streaming the user turned off can't show a live view
          const active = _getValue(element, hbResponse, i).value;
          properties.push(connectivity(active === 0 || active === false ? "UNREACHABLE" : "OK", now));
          break;
        }
        default:
          debug("ERROR: statusReport unknown/handled device", element, reportState);
      }
    } else if (element.interface.toLowerCase() === "alexa.endpointhealth") {
      properties.push(connectivity("UNREACHABLE", now));
    } else {
      debug("ERROR: statusReport error", element, _getValue(element, hbResponse, i));
    }
  });

  return properties;
}

// For a door, on ( or detected ) means anything other than closed
// Homebridge has no value for this yet, so there is no state to report. Alexa gets an error if nothing else is left.
function _isUnknown(element, hbResponse) {
  const missing = (item) => (_getHBValue(item, hbResponse).value ?? null) === null;
  switch (element.interface.toLowerCase()) {
    case "alexa.endpointhealth": // Reports its own state when there is no value
      return false;
    case "alexa.colorcontroller":
      return missing(element.hue) || missing(element.saturation);
    case "alexa.lockcontroller": // LockCurrentState.UNKNOWN = 3
      return missing(element) || _getHBValue(element, hbResponse).value === 3;
    default:
      return missing(element) || (element.activeIid !== undefined && missing({ aid: element.aid, iid: element.activeIid }));
  }
}

function _isOn(element, value) {
  if (element.closedValue !== undefined && value !== undefined && value !== null) {
    return value !== element.closedValue;
  }
  return Boolean(value);
}

function mergeCookies(into, from) {
  // debug("into", into);
  for (const cookie in from) {
    switch (cookie) {
      case "SetMute":
      case "AdjustVolume":
      case "StepAdjustVolume":
      case "SetVolume":
        // debug("merge cookie %s = %s into %s", cookie, from[cookie], JSON.stringify(into));
        into[cookie] = from[cookie];
        // debug("after", JSON.stringify(into));
        // into = into.push({cookie: from[cookie]});
        break;
      case "ReportState":
        // debug("merge cookie %s = %s into %s", cookie, from[cookie], into[cookie]);
        var temp = JSON.parse(into[cookie]).concat(JSON.parse(from[cookie]));
        into[cookie] = JSON.stringify(temp);
        break;
      default:
      // debug("Not merging cookie", cookie);
    }
  }
}

function mergeInputCookies(into, from) {
  // debug("into", JSON.parse(into['Active Identifier']).iid);
  var inputs = {};
  var activeIdentifier = JSON.parse(into['Active Identifier']).iid;
  for (const cookie in from) {
    // debug("mergeInputCookies", cookie, from[cookie]);
    switch (cookie) {
      case "Channel":
      case "ReportState":
        break;
      default:
        var input = JSON.parse(from[cookie]);
        input["iid"] = activeIdentifier;
        if (cookie.substring(0, 10) === "Station - ") {
          into[cookie.substring(10)] = JSON.stringify(input);
        } else {
          into[cookie] = JSON.stringify(input);
        }
    }

  }
  return inputs;
}

// HomeKit devices list the values they support in up to three ways, all optional
function isValidValue(value, devices = {}) {
  const range = devices["valid-values-range"];
  return (!devices["valid-values"] || devices["valid-values"].includes(value))
    && (!range || (value >= range[0] && value <= range[1]))
    && value >= (devices.minValue ?? value) && value <= (devices.maxValue ?? value);
}

function mergeCapabilities(into, from) {
  for (const capability in from) {
    switch (from[capability].interface) {
      case "Alexa.Speaker":
      case "Alexa.StepSpeaker":
      case "Alexa.InputController":
      case "Alexa.ChannelController":
        // debug("merge capability %s = %s into %s", from[capability].interface, JSON.stringify(from[capability]), JSON.stringify(into));
        // into[capability] = from[capability];
        into.push(from[capability]);
        // debug("after", JSON.stringify(into));
        break;
      default:
      // debug("Not merging capability", from[capability].interface);
    }
  }
}

function lookupCapabilities(capability, options, operations, devices) {
  var response = [];
  switch (capability) {
    case "PlaybackController":
      // debug("operations", Object.keys(operations));
      var supported = Object.keys(operations);
      supported = supported.filter(function (item) {
        return item !== 'ReportState';
      });
      // debug("supported", supported);
      response.push({
        type: "AlexaInterface",
        interface: "Alexa.PlaybackController",
        version: "3",
        supportedOperations: supported
      });
      break;
    case "ChannelController":
      response.push({
        type: "AlexaInterface",
        interface: "Alexa.ChannelController",
        version: "3",
        properties: {
          supported: [{
            name: "channel"
          }],
          proactivelyReported: false,
          retrievable: true
        }
      });
      break;
    case "Input Source": {
      let inputSupported = Object.keys(operations);
      inputSupported = inputSupported.filter(function (item) {
        return item.substring(0, 10) !== 'Station - ';
      });
      var inputs = [];
      inputSupported.forEach((item) => {
        inputs.push({
          name: item
        });
      });

      response.push({
        type: "AlexaInterface",
        interface: "Alexa.InputController",
        version: "3",
        properties: {
          supported: [{
            name: "input"
          }],
          proactivelyReported: false,
          retrievable: true
        },
        inputs: inputs
      });
      break;
    }
    case "ThermostatController":
      {
        // debug("operations", Object.keys(operations));
        let ops = Object.keys(operations);
        // debug("Supp", ops);
        let supported = [];
        ops.forEach(function (key) {
          if (key === "thermostatMode" || key === "upperSetpoint" || key === "lowerSetpoint" || key === "targetSetpoint") {
            supported.push({
              "name": key
            });
          }
        });
        // debug("supported", supported);
        response.push({
          "type": "AlexaInterface",
          "interface": "Alexa.ThermostatController",
          "version": "3",
          "properties": {
            "supported": supported,
            "proactivelyReported": false,
            "retrievable": true
          },
          "configuration": {
            "supportsScheduling": false,
            "supportedModes": ["HEAT", "COOL", "AUTO", "OFF"].filter(mode => ops.includes("thermostatMode" + mode))
          }
        });
      }
      break;
    case "Volume":
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.Speaker",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "volume"
          }],
          "proactivelyReported": false,
          "retrievable": true
        }
      });
      break;
    case "Volume Selector":
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.StepSpeaker",
        "version": "3"
      });
      break;
    case "Color Temperature":
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.ColorTemperatureController",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "colorTemperatureInKelvin"
          }],
          "proactivelyReported": false,
          "retrievable": true
        }
      });
      break;
    case "ColorController":
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.ColorController",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "color"
          }],
          "proactivelyReported": false,
          "retrievable": true
        }
      });
      break;
    case "Rotation Speed": // RotationSpeed
    case "Brightness": // Brightness
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.PowerLevelController",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "powerLevel"
          }],
          "proactivelyReported": false,
          "retrievable": true
        }
      });
      break;
    case "Target Position":
      if (options.blind) {
        // Range Controller version
        debug("Target Position", devices);
        if (!devices) {
          devices = {};
        }
        if (!devices.maxValue) {
          devices.maxValue = 100;
        }
        if (!devices.minValue) {
          devices.minValue = 0;
        }
        response.push({
          "type": "AlexaInterface",
          "interface": "Alexa.RangeController",
          "instance": "Blind.Lift",
          "version": "3",
          "properties": {
            "supported": [{
              "name": "rangeValue"
            }],
            "proactivelyReported": false,
            "retrievable": true
          },
          "capabilityResources": {
            "friendlyNames": [{
              "@type": "asset",
              "value": {
                "assetId": "Alexa.Setting.Opening"
              }
            }]
          },
          "configuration": {
            "supportedRange": {
              "minimumValue": devices.minValue,
              "maximumValue": devices.maxValue,
              "precision": 1
            },
            "unitOfMeasure": "Alexa.Unit.Percent"
          },
          "semantics": {
            "actionMappings": [{
              "@type": "ActionsToDirective",
              "actions": ["Alexa.Actions.Close"],
              "directive": {
                "name": "SetRangeValue",
                "payload": {
                  "rangeValue": 0
                }
              }
            },
            {
              "@type": "ActionsToDirective",
              "actions": ["Alexa.Actions.Open"],
              "directive": {
                "name": "SetRangeValue",
                "payload": {
                  "rangeValue": devices.maxValue
                }
              }
            },
            {
              "@type": "ActionsToDirective",
              "actions": ["Alexa.Actions.Lower"],
              "directive": {
                "name": "AdjustRangeValue",
                "payload": {
                  "rangeValueDelta": -10,
                  "rangeValueDeltaDefault": false
                }
              }
            },
            {
              "@type": "ActionsToDirective",
              "actions": ["Alexa.Actions.Raise"],
              "directive": {
                "name": "AdjustRangeValue",
                "payload": {
                  "rangeValueDelta": 10,
                  "rangeValueDeltaDefault": false
                }
              }
            }
            ],
            "stateMappings": [{
              "@type": "StatesToValue",
              "states": ["Alexa.States.Closed"],
              "value": devices.minValue
            },
            {
              "@type": "StatesToRange",
              "states": ["Alexa.States.Open"],
              "range": {
                "minimumValue": 1,
                "maximumValue": devices.maxValue
              }
            }
            ]
          }
        });
      } else {
        // Original logic
        response.push({
          "type": "AlexaInterface",
          "interface": "Alexa.PowerController",
          "version": "3",
          "properties": {
            "supported": [{
              "name": "powerState"
            }],
            "proactivelyReported": false,
            "retrievable": true
          }
        });
        response.push({
          "type": "AlexaInterface",
          "interface": "Alexa.PowerLevelController",
          "version": "3",
          "properties": {
            "supported": [{
              "name": "powerLevel"
            }],
            "proactivelyReported": false,
            "retrievable": true
          }
        });
      }

      break;
    case "Target Door State":
      if (options.door) {
        // Mode Controller version
        response.push({
          "type": "AlexaInterface",
          "interface": "Alexa.ModeController",
          "instance": "GarageDoor.Position",
          "version": "3",
          "properties": {
            "supported": [{
              "name": "mode"
            }],
            "retrievable": true,
            "proactivelyReported": false
          },
          "capabilityResources": {
            "friendlyNames": [{
              "@type": "asset",
              "value": {
                "assetId": "Alexa.Setting.Mode"
              }
            }]
          },
          "configuration": {
            "ordered": false,
            "supportedModes": [{
              "value": "Position.Up",
              "modeResources": {
                "friendlyNames": [{
                  "@type": "asset",
                  "value": {
                    "assetId": "Alexa.Value.Open"
                  }
                }]
              }
            },
            {
              "value": "Position.Down",
              "modeResources": {
                "friendlyNames": [{
                  "@type": "asset",
                  "value": {
                    "assetId": "Alexa.Value.Close"
                  }
                }]
              }
            }
            ]
          },
          "semantics": {
            "actionMappings": [{
              "@type": "ActionsToDirective",
              "actions": ["Alexa.Actions.Close", "Alexa.Actions.Lower"],
              "directive": {
                "name": "SetMode",
                "payload": {
                  "mode": "Position.Down"
                }
              }
            },
            {
              "@type": "ActionsToDirective",
              "actions": ["Alexa.Actions.Open", "Alexa.Actions.Raise"],
              "directive": {
                "name": "SetMode",
                "payload": {
                  "mode": "Position.Up"
                }
              }
            }
            ],
            "stateMappings": [{
              "@type": "StatesToValue",
              "states": ["Alexa.States.Closed"],
              "value": "Position.Down"
            },
            {
              "@type": "StatesToValue",
              "states": ["Alexa.States.Open"],
              "value": "Position.Up"
            }
            ]
          }
        });
      } else {
        // Original version
        response.push({
          "type": "AlexaInterface",
          "interface": "Alexa.PowerController",
          "version": "3",
          "properties": {
            "supported": [{
              "name": "powerState"
            }],
            "proactivelyReported": false,
            "retrievable": true
          }
        });
      }
      break;
    case "Active": // Active on a Fan 2 aka Dyson or Valve
    case "On":
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.PowerController",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "powerState"
          }],
          "proactivelyReported": false,
          "retrievable": true
        }
      });
      break;
    case "Lock Target State":
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.LockController",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "lockState"
          }],
          "proactivelyReported": false,
          "retrievable": true
        }
      });
      break;
    case "Current Temperature":
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.TemperatureSensor",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "temperature"
          }],
          "proactivelyReported": false,
          "retrievable": true
        }
      });
      break;
    case "Preset":
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.ChannelController",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "channel"
          }],
          "proactivelyReported": false,
          "retrievable": true
        }
      });
      break;
    case "Motion Detected":
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.MotionSensor",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "detectionState"
          }],
          "proactivelyReported": options.routines,
          "retrievable": true
        }
      });
      break;
    case "Contact Sensor State": // Contact Sensor State
    case "Current Position":
    case "Current Door State": // Current Door state
    case "Occupancy Detected": // Occupancy Sensor
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.ContactSensor",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "detectionState"
          }],
          "proactivelyReported": options.routines,
          "retrievable": true
        }
      });
      break;
    case "Smoke Detected": // Smoke Sensor
    case "Carbon Monoxide Detected": // Carbon Monoxide Sensor
    case "Leak Detected": // Leak Sensor
      if (options.alexaAlertSensors) {
        response.push({
          "type": "AlexaInterface",
          "interface": "Alexa.ContactSensor",
          "version": "3",
          "properties": {
            "supported": [{
              "name": "detectionState"
            }],
            "proactivelyReported": options.routines,
            "retrievable": true
          }
        });
      }
      break;
    case "RTCSessionController": // Camera live view over WebRTC
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.RTCSessionController",
        "version": "3",
        "configuration": {
          "isFullDuplexAudioSupported": false
        }
      });
      break;
    case "EndpointHealth": // Whether a camera can stream, read from its streaming Active characteristic
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.EndpointHealth",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "connectivity"
          }],
          "proactivelyReported": false,
          "retrievable": true
        }
      });
      break;
    case "Programmable Switch Event": // Doorbell
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.DoorbellEventSource",
        "version": "3",
        "proactivelyReported": true
      });
      break;
    case "Remote Key": // Current Door state
      response.push({
        "type": "AlexaInterface",
        "interface": "Alexa.PlaybackController",
        "version": "3",
        "supportedOperations": ["Play", "Pause", "Stop", "Next"].concat(isValidValue(0, devices) ? ["Rewind"] : [])
      });
      break;
    default:
      // Missing capabilities
      // debug("ERROR: Missing capability", capability);
      break;
  }
  // debug("lookupCapabilities", response);
  return response;
}

function normalizeName(id) {
  switch (id) {
    case "0000003E":
      return ("Accessory Information");
    case "000000BB":
      return ("Air Purifier");
    case "0000008D":
      return ("Air Quality Sensor");
    case "00000096":
      return ("Battery Service");
    case "00000097":
      return ("Carbon Dioxide Sensor");
    case "0000007F":
      return ("Carbon Monoxide Sensor");
    case "00000080":
      return ("Contact Sensor");
    case "00000081":
      return ("Door");
    case "00000121":
      return ("Doorbell");
    case "00000040":
      return ("Fan");
    case "000000B7":
      return ("Fan v2");
    case "000000BA":
      return ("Filter Maintenance");
    case "000000D7":
      return ("Faucet");
    case "00000041":
      return ("Garage Door Opener");
    case "000000BC":
      return ("Heater Cooler");
    case "000000BD":
      return ("Humidifier Dehumidifier");
    case "00000082":
      return ("Humidity Sensor");
    case "000000CF":
      return ("Irrigation System");
    case "00000083":
      return ("Leak Sensor");
    case "00000084":
      return ("Light Sensor");
    case "00000043":
      return ("Lightbulb");
    case "00000044":
      return ("Lock Management");
    case "00000045":
      return ("Lock Mechanism");
    case "00000112":
      return ("Microphone");
    case "00000085":
      return ("Motion Sensor");
    case "00000086":
      return ("Occupancy Sensor");
    case "00000047":
      return ("Outlet");
    case "0000007E":
      return ("Security System");
    case "000000CC":
      return ("Service Label");
    case "000000B9":
      return ("Slat");
    case "00000087":
      return ("Smoke Sensor");
    case "00000113": // Speaker Service
      return ("Speaker");
    case "00000089":
      return ("Stateless Programmable Switch");
    case "00000049":
      return ("Switch");
    case "0000008A":
      return ("Temperature Sensor");
    case "0000004A":
      return ("Thermostat");
    case "000000D0":
      return ("Valve");
    case "0000008B":
      return ("Window");
    case "0000008C":
      return ("Window Covering");
    case "00000110": // Camera RTP Stream Management
    case "00008031": // Camera Multi-Tier RTP Stream Management
    case "00000111":
      return ("Camera");
    case "00000098": // Apple TV
      return ("Apple TV");
    case "000000D8": // Service Television
      return ("Television");
    case "000000D9": // Service "Input Source"
      return ("Input Source");
    default:
    // debug("Missing HB Type", id);
  }
}

function lookupDisplayCategory(service) {
  var category;
  switch (service.substr(0, 8)) {
    case "00000113": // SPEAKER
      category = ["SPEAKER"];
      break;
    case "000000D8": // Service "Television"
    case "00000098": // TV
      category = ["TV"];
      break;
    case "00000043": // lightbulb
      category = ["LIGHT"];
      break;
    case "0000008C": // Window Covering
      category = ["INTERIOR_BLIND"];
      break;
    case "000000D0": // Valve / Sprinkler
      category = ["OTHER"];
      break;
    case "00000041": // Garage Door
      category = ["GARAGE_DOOR"];
      break;
    case "00000045": // Garage Door
      category = ["SMARTLOCK"];
      break;
    case "00000047":
      // Outlet
      category = ["SMARTPLUG"];
      break;
    case "00000049":
    case "000000BB": // Air purifier
    case "000000BD": // Humidifier Dehumidifier
      // Switch
      category = ["SWITCH"];
      break;
    case "00000040": // Fan
    case "000000B7": // Fan2
      category = ["FAN"];
      break;
    case "0000008A":
      category = ["TEMPERATURE_SENSOR"];
      break;
    case "00000080":
    case "00000086": // Occupancy Sensor
    case "00000087": // Smoke Sensor
    case "0000007F": // Carbon Monoxide Sensor
    case "00000083": // Leak Sensor
      category = ["CONTACT_SENSOR"];
      break;
    case "00000121": // Doorbell
      category = ["DOORBELL"];
      break;
    case "00000110": // Camera RTP Stream Management
    case "00008031": // Camera Multi-Tier RTP Stream Management
      category = ["CAMERA"];
      break;
    case "00000085":
      category = ["MOTION_SENSOR"];
      break;
    case "0000004A":
    case "000000BC":
      category = ["THERMOSTAT"];
      break;
    default:
      // No mapping exists
      // debug("No display category for %s using other", service.substr(0, 8));
      category = ["OTHER"];
      break;
  }
  return category;
}

function reportState(_interface, context) {
  return {
    "interface": _interface,
    "deviceID": context.deviceID,

    "aid": context.aid,
    "iid": context.liid
  };
}

// HomeKit door states are 0 for open and 1 for closed, the reverse of a switch or contact sensor
function doorReportState(_interface, context) {
  return Object.assign(reportState(_interface, context), { "closedValue": 1 });
}

function cookie(context) {
  return JSON.stringify({
    "deviceID": context.deviceID,

    "aid": context.aid,
    "iid": context.liid
  });
}

function cookieV(_value, context) {
  return JSON.stringify({
    "deviceID": context.deviceID,

    "aid": context.aid,
    "iid": context.liid,
    "value": _value
  });
}

function isAppleTV(device) {
  if (device.info.Manufacturer === "Apple" && device.info.Model === "Apple TV" && atvButton(device.name)) {
    return true;
  } else {
    return false;
  }
}

function isYamaha(device) {
  //if (device.info.Manufacturer === "yamaha-home") debug("isYamaha %s - %s", device.info.Name, device.name);
  if (device.info.Manufacturer === "yamaha-home" && device.info.Name.substr(0, device.info.Name.indexOf(" ")) === "Spotify" && _yamahaButton(device.info.Name)) {
    debug("isYamaha %s - %s = true", device.info.Name, device.name);
    return true;
  } else {
    return false;
  }
}

function _yamahaButton(name) {
  debug('_yamahaButton', name);
  switch (name.substr(0, name.lastIndexOf(" "))) {
    // case "Pair":
    case "Skip Fwd":
    case "Skip Rev":
    case "Play":
    case "Pause":
    case "Spotify":
      return true;
    default:
      return false;
  }
}

function atvButton(name) {
  // debug('atvButton', name);
  try {
    switch (name.substr(0, name.indexOf('(')).trim()) {
      // case "Pair":
      case "Menu":
      case "TV/Home":
      case "Mic/Siri":
      case "Play":
      case "Pause":
      case "Up":
      case "Down":
      case "Left":
      case "Right":
      case "Select":
      case "Sleep":
        return true;
      default:
        return false;
    }
  } catch (err) {
    debug('ERROR: atvButton()', name, err);
    return false;
  }
}

function playbackNameTranslate(name) {
  // If the name has a parenthesis or a single quote in it, we need to remove it and any trailing spaces
  const cleanName = name.split('\'')[0].split('(')[0].trim();
  debug("split %s => %s", name, cleanName);
  switch (cleanName) {
    case "Menu": // Apple TV
      return "Stop";
    case "Skip Fwd": // Yamaha
    case "Right": // Apple-TV-Remote
      return "Next";
    case "Skip Rev": // Yamaha
    case "Left": // Apple-TV-Remote
      return "Rewind";
    default:
      return cleanName;
  }
}

function round(value, precision) {
  var multiplier = Math.pow(10, precision || 0);
  return Math.round(value * multiplier) / multiplier;
}

function inputs(options, accessories) {
  // Create input controller Object

  options.inputs.forEach(function (input) {
    // debug("Input", input);
    var inputs = [];
    var cookies = {};

    // Find endpoint that should be part of the input

    input.devices.forEach(function (device) {
      // debug("Device", device);

      cookies = Object.assign(cookies, _getCookie(device, accessories));

      inputs.push({
        name: device.alexaName
      });
    });

    accessories = _insertInputCapability(input, inputs, cookies, accessories);
  });

  return (accessories);
}

function channel(options, accessories) {
  // Create input controller Object

  options.channel.forEach(function (input) {
    // debug("Input", input);
    // var inputs = [];
    var cookies = {};

    input.alexaName = "ChangeChannel";
    // debug("Input", input);
    cookies = Object.assign(cookies, _getChannelCookie(input, accessories));
    // debug("cookies", cookies);
    accessories = _insertChannelCapability(input, cookies, accessories);
  });

  return (accessories);
}

function combine(options, accessories) {
  var cleanup = [];
  var combine = [];
  // A mistake in one entry skips that entry, it must not stop discovery
  const logError = (message) => (options.log && options.log.error ? options.log.error(message) : debug(message));
  // debug("Combine", Array.isArray(options.combine), options.combine);
  if (!Array.isArray(options.combine)) {
    combine.push(options.combine);
  } else {
    combine = options.combine;
  }
  debug("Combine-2", Array.isArray(combine), combine);
  combine.forEach(function (combine) {
    var from = [];
    var target;
    var fromCleanup = [];

    debug("combine", combine);
    const fromNames = typeof combine?.from === 'string' ? [combine.from] : combine?.from;
    if (typeof combine?.into !== 'string' || !Array.isArray(fromNames) || fromNames.length < 1) {
      logError(`ERROR: combine entry ${JSON.stringify(combine)} skipped. Each entry needs 'into', a device name, and 'from', a list of device names.`);
      return;
    }
    combine = { into: combine.into, from: fromNames };
    for (const endpoint in accessories.event.payload.endpoints) {
      // debug(endpoint);
      // debug("endpoints", combine, accessories.event.payload.endpoints[endpoint].friendlyName);
      if (combine.into === accessories.event.payload.endpoints[endpoint].friendlyName) {
        target = endpoint;
      }
      combine.from.forEach(function (unit) {
        // debug("unit", unit);
        if (unit === accessories.event.payload.endpoints[endpoint].friendlyName) {
          from.push(accessories.event.payload.endpoints[endpoint]);
          fromCleanup.push(endpoint);
        }
      });
    }

    // issue #388 - Better debugging
    combine.from.filter(name => !from.some(device => device.friendlyName === name)).forEach(function (name) {
      logError(`ERROR: combine from device '${name}' not found.`);
    });
    if (from.length && accessories.event.payload.endpoints[target]) {
      // debug("Combine", accessories.event.payload.endpoints[target], from);
      _combineAlexaDevices(accessories.event.payload.endpoints[target], from);
      // Only remove the from devices once they are part of the into device
      cleanup = cleanup.concat(fromCleanup);
      // console.log('\n', JSON.stringify(accessories));
    } else if (!target) {
      logError(`ERROR: combine into device '${combine.into}' not found, so its from devices were kept as they are.`);
    }
    //  } else {
    //    console.log("ERROR: combine settings problem");
  });
  if (cleanup.length > 0) {
    cleanup.forEach(function (endpoint) {
      delete accessories.event.payload.endpoints[endpoint];
    });
    // debug(JSON.stringify(accessories.event.payload.endpoints));
    accessories.event.payload.endpoints = accessories.event.payload.endpoints.filter(function (e) {
      return e;
    });
  }
  // debug("Combine complete");
  return (accessories);
}

function _insertChannelCapability(input, cookies, accessories) {
  //
  // debug("Accessories", accessories);
  for (const endpoint in accessories.event.payload.endpoints) {
    if (input.into === accessories.event.payload.endpoints[endpoint].friendlyName) {
      accessories.event.payload.endpoints[endpoint].capabilities.push({
        "type": "AlexaInterface",
        "interface": "Alexa.ChannelController",
        "version": "3",
        "properties": {
          "supported": [{
            "name": "channel"
          }],
          "proactivelyReported": false,
          "retrievable": true
        }
      });

      accessories.event.payload.endpoints[endpoint].cookie =
        Object.assign({}, accessories.event.payload.endpoints[endpoint].cookie, cookies);
      // debug("Cookies", accessories.event.payload.endpoints[endpoint].cookie);
    }
  }

  return (accessories);
}

function _insertInputCapability(input, inputs, cookies, accessories) {
  //
  for (const endpoint in accessories.event.payload.endpoints) {
    if (input.into === accessories.event.payload.endpoints[endpoint].friendlyName) {
      accessories.event.payload.endpoints[endpoint].capabilities.push({
        type: "AlexaInterface",
        interface: "Alexa.InputController",
        version: "3",
        properties: {
          supported: [{
            name: "input"
          }],
          proactivelyReported: false,
          retrievable: true
        },
        inputs: inputs
      });
      // debug("Cookies", cookies);
      accessories.event.payload.endpoints[endpoint].cookie =
        Object.assign({}, accessories.event.payload.endpoints[endpoint].cookie, cookies);
    }
  }

  return (accessories);
}

function _getCookie(device, accessories) {
  var cookie = {};
  for (const endpoint in accessories.event.payload.endpoints) {
    if (device.name === accessories.event.payload.endpoints[endpoint].friendlyName &&
      device.manufacturer === accessories.event.payload.endpoints[endpoint].manufacturerName) {
      // debug(accessories.event.payload.endpoints[endpoint].cookie);
      if (accessories.event.payload.endpoints[endpoint].cookie.TurnOn) {
        cookie[device.alexaName] = accessories.event.payload.endpoints[endpoint].cookie.TurnOn;
        return (cookie);
      }
    }
  }
}

function _getChannelCookie(device, accessories) {
  var cookie = {};
  for (const endpoint in accessories.event.payload.endpoints) {
    if (device.name === accessories.event.payload.endpoints[endpoint].friendlyName &&
      device.manufacturer === accessories.event.payload.endpoints[endpoint].manufacturerName) {
      // debug(accessories.event.payload.endpoints[endpoint].cookie);
      if (accessories.event.payload.endpoints[endpoint].cookie.Channel) {
        cookie[device.alexaName] = accessories.event.payload.endpoints[endpoint].cookie.Channel;
        return (cookie);
      }
    }
  }
}

// Original Version
//
// { interface: "alexa.colorcontroller",
//   aid: 101,
//   iid: 10 }

function _getValue(element, hbResponse) {
  var value;
  if (element.interface.toLowerCase() === "alexa.colorcontroller") {
    value = {
      hue: _round(_getHBValue(element.hue, hbResponse).value, 1),
      saturation: _round(_getHBValue(element.saturation, hbResponse).value / 100, 4),
      brightness: _round(_getHBValue(element.brightness, hbResponse).value / 100, 4)
    };
    // debug("Color Value", value);
    return {
      value: value,
      status: 0
    };
  } else {
    return _getHBValue(element, hbResponse);
  }
}

function _getHBValue(element, hbResponse) {
  // debug("_getHBValue", JSON.stringify(element), JSON.stringify(hbResponse));
  var value, status;
  for (const i in hbResponse) {
    if (hbResponse[i].aid === element.aid && hbResponse[i].iid === element.iid) {
      value = hbResponse[i].value;
      status = hbResponse[i].status;
      break;
    }
  }
  return {
    value: value,
    status: status
  };
}

function _round(value, precision) {
  var multiplier = Math.pow(10, precision || 0);
  return Math.round(value * multiplier) / multiplier;
}

// New version

/* statusObject {
  body: '?id=101.10,101.11',
  interface: 'Alexa.PowerController,Alexa.PowerLevelController',
  deviceID: 'CC:22:3D:E3:CE:30',
  spacer: ','
}

  element    Alexa.PowerController
  hbResponse [
    { aid: 101, iid: 11, value: 100 },
    { aid: 101, iid: 10, value: false }
  ]
*/

/*
function _getValue(element, hbResponse, i) {
  var value;
  if (element.toLowerCase() === "alexa.colorcontroller") {
    value = {
      "hue": round(hbResponse[i].value, 1),
      "saturation": round(hbResponse[i + 1].value / 100, 4),
      "brightness": round(hbResponse[i + 2].value / 100, 4)
    };
    debug("Color Value", value);
    return {
      "value": value,
      "status": 0
    };
  } else {
    return {
      "value": hbResponse[i].value,
      "status": hbResponse[i].status
    };
  }
}
*/

function _combineAlexaDevices(into, from) {
  from.forEach(function (device) {
    // debug('\nFrom', device.friendlyName);
    // Combine Cookies
    for (const cookie in device.cookie) {
      if (!into.cookie[cookie] && cookie !== 'ReportState') {
        // debug('Combining', device.friendlyName, cookie);
        into.cookie[cookie] = device.cookie[cookie];
      } else if (cookie === 'ReportState') {
        debug('Combining ReportState', device.friendlyName, into.cookie, device.cookie[cookie]);
        var cookieReportState = JSON.parse(device.cookie[cookie]);

        debug("into.cookie[cookie]", into.cookie[cookie]);
        let before = [];
        if (into.cookie[cookie]) {
          before = JSON.parse(into.cookie[cookie]);
        }
        // debug('Report state before', before);
        for (const reportState in cookieReportState) {
          debug('Combining Cookie', device.friendlyName, cookie, cookieReportState[reportState].interface);
          if (!_existingCapability(before, cookieReportState[reportState])) {
            before.push(cookieReportState[reportState]);
          }
        }
        into.cookie[cookie] = JSON.stringify(before);
      } else {
        // debug('ERROR: duplicate cookie', device.friendlyName, cookie);
      }
    } // Finshed combining cookies, now need to combine capabilities
    // Combine capabilities
    device.capabilities.forEach(function (capability) {
      if (capability.interface !== 'Alexa') {
        debug('Combining capability', device.friendlyName, capability.interface);
        if (!_existingCapability(into.capabilities, capability)) {
          into.capabilities.push(capability);
        }
      }
    });
  });
  // debug('\nAfter', JSON.stringify(into, null, 4));
}

function _existingCapability(into, from) {
  var found = false;
  into.forEach((item) => {
    if (item.interface === from.interface) {
      debug("%s === %s", item.interface, from.interface);
      found = true;
    }
  });
  return found;
}

function _lockState(state) {
  // Characteristic.LockCurrentState.UNSECURED = 0;
  // Characteristic.LockCurrentState.SECURED = 1;
  // Characteristic.LockCurrentState.JAMMED = 2;
  // Characteristic.LockCurrentState.UNKNOWN = 3;
  switch (state) {
    case 0:
      return "UNLOCKED";
    case 1:
      return "LOCKED";
    default:
      return "JAMMED";
  }
}

function _getHeaterCoolerMode(mode, active) {
  // Characteristic.TargetHeaterCoolerState.AUTO = 0;
  // Characteristic.TargetHeaterCoolerState.HEAT = 1;
  // Characteristic.TargetHeaterCoolerState.COOL = 2;
  return active ? ["AUTO", "HEAT", "COOL"][mode] : "OFF";
}

function _getThermoMode(mode) {
  // Characteristic.CurrentHeatingCoolingState.OFF = 0;
  // Characteristic.CurrentHeatingCoolingState.HEAT = 1;
  // Characteristic.CurrentHeatingCoolingState.COOL = 2;
  switch (mode) {
    case 0:
      return "OFF";
    case 1:
      return "HEAT";
    case 2:
      return "COOL";
    case 3:
      return "AUTO";
  }
}


function checkEventDeviceList(endpoints) {
  if (this.deviceList && this.deviceList.length > 0 && ['allow', 'deny'].includes(this.deviceListHandling)) {
    debug(`INFO: DeviceList - The following devices are ${this.deviceListHandling} =>`, this.deviceList);
    var response = [];
    for (const key in endpoints) {
      var endpoint = endpoints[key];
      if (this.deviceListHandling === "allow") {
        if (verifyDeviceInList(this.deviceList, endpoint.friendlyName)) {
          response[key] = endpoint;
          debug("INFO: DeviceList - allow =>", endpoint.friendlyName);
        }
      } else if (this.deviceListHandling === "deny") {
        if (verifyDeviceInList(this.deviceList, endpoint.friendlyName)) {
          debug("INFO: DeviceList - deny =>", endpoint.friendlyName);
        } else {
          response[key] = endpoint;
        }
      }
    }
    return (response);
  } else if (['none'].includes(this.deviceListHandling)) {
    debug("INFO: DeviceList - none");
    return endpoints;
  } else {
    debug("INFO: DeviceList empty feature not enabled or config error in deviceListHandling");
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
