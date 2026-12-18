// var debug = require('debug')('alexa:Characteristic');
var messages = require('./messages.js');

module.exports = {
  Characteristic: Characteristic
};

/*
 * Homebridges -> Homebridge -> Accessory -> Service -> Characteristic
 */

function Characteristic(devices, context) {
  // debug("Characteristic", devices, context);
  this.aid = context.aid;
  this.iid = devices.iid;
  context.liid = devices.iid;
  this.type = devices.type.substring(0, 8);
  this.perms = devices.perms;
  this.value = devices.value;

  // Overide Brightness/Rotation Speed with Volume for Fake speakers
  // debug("Speaker", devices);
  if (context.options.speakers && context.options.speakers.some(function (element) {
    // debug("SPEAKER", element.manufacturer === context.info.Manufacturer && element.name === context.info.Name, devices.description);
    return (element.manufacturer === context.info.Manufacturer && element.name === context.info.Name);
  }) && (devices.description === "Brightness" || devices.description === "Rotation Speed")) {
    this.type = "00000119"; // Volume Characteristic
    this.description = "Volume";
  } else {
    this.description = devices.description;
  }

  var actions = _getActions(this.description, context, devices);
  this.cookie = actions.cookie;
  this.reportState = actions.reportState;
  // debug("lookup", this.description, context.service); // Programmable Switch Event Doorbell
  // Don't lookup capabilities for PSE unless it is a Doorbell
  if (this.description === "Programmable Switch Event" && context.service === "Doorbell") {
    this.capabilities = messages.lookupCapabilities(this.description, context.options);
  } else if (this.description !== "Programmable Switch Event") {
    this.capabilities = messages.lookupCapabilities(this.description, context.options, undefined, devices);
  }
  this.hapEvents = actions.hapEvents;
  // debug("%s %s Cookie %s Capability %s", context.name, this.iid, JSON.stringify(this.cookie), JSON.stringify(this.capabilities));
  this.getCharacteristic = {
    aid: context.aid,
    iid: this.iid
  };
}

// HomeKit devices list the values they support in up to three ways, all optional
function _isValidValue(value, devices) {
  const range = devices["valid-values-range"];
  return (!devices["valid-values"] || devices["valid-values"].includes(value))
    && (!range || (value >= range[0] && value <= range[1]))
    && value >= (devices.minValue ?? value) && value <= (devices.maxValue ?? value);
}

function _getActions(description, context, devices) {
  var cookie = {};
  var reportState = [];
  var hapEvents = [];
  // debug("_getActions", description, devices);
  switch (description) {
    case "Active": // Active on a Fan 2 aka Dyson or Valve
    case "On": // Accessory On/Off
      // debug("On/Active", context.name);
      reportState.push(messages.reportState("Alexa.PowerController", context));
      cookie["TurnOn"] = messages.cookieV(1, context);
      cookie["TurnOff"] = messages.cookieV(0, context);
      break;
    case "Rotation Speed": // RotationSpeed
      reportState.push(messages.reportState("Alexa.PowerLevelController", context));
      cookie["AdjustPowerLevel"] = messages.cookie(context);
      cookie["SetPowerLevel"] = messages.cookie(context);
      break;
    /*
  case "Configured Name": // Channel Change Hack
    cookie["Channel"] = messages.cookie(context);
    debug("Channel", context);
    break;
    */
    case "Active Identifier": // Channel Change Hack
      cookie["Active Identifier"] = messages.cookie(context);
      break;
    case "Brightness": // Brightness
      reportState.push(messages.reportState("Alexa.PowerLevelController", context));
      cookie["AdjustPowerLevel"] = messages.cookie(context);
      cookie["SetPowerLevel"] = messages.cookie(context);
      cookie["BrightnessTurnOn"] = "true";
      break;
    case "Current Temperature": // Current Temperature
      reportState.push(messages.reportState("Alexa.TemperatureSensor", context));
      break;
    case "Motion Detected": // Motion sensor state
      reportState.push(messages.reportState("Alexa.MotionSensor", context));
      hapEvents[JSON.stringify({
        "deviceID": context.deviceID,

        "aid": context.aid,
        "iid": context.liid
      })] = {
        "endpointID": context.endpointID,
        "friendlyName": context.name,
        "true": "DETECTED",
        "false": "NOT_DETECTED",
        "1": "DETECTED",
        "0": "NOT_DETECTED",
        "template": "MotionSensor"
      };
      break;
    case "Current Door State": // Current Door state
    case "Current Position": // Current Door state
      if (description === "Current Door State") {
        reportState.push(messages.doorReportState("Alexa.ContactSensor", context));
      } else {
        reportState.push(messages.reportState("Alexa.ContactSensor", context));
      }
      // The value property of CurrentDoorState must be one of the following:
      // Characteristic.CurrentDoorState.OPEN = 0;
      // Characteristic.CurrentDoorState.CLOSED = 1;
      // Characteristic.CurrentDoorState.OPENING = 2;
      // Characteristic.CurrentDoorState.CLOSING = 3;
      // Characteristic.CurrentDoorState.STOPPED = 4;
      //
      // Validated againt door states

      hapEvents[JSON.stringify({
        "deviceID": context.deviceID,

        "aid": context.aid,
        "iid": context.liid
      })] = {
        "endpointID": context.endpointID,
        "friendlyName": context.name,
        "0": "DETECTED", // Aka open for Alexa
        "1": "NOT_DETECTED",
        //  "2": "DETECTED",
        //  "3": "DETECTED",
        //  "4": "DETECTED",
        "template": "ContactSensor"
      };
      if (description === "Current Position") {
        // A blind is 0 when closed and anything above 0 is open, so every position sends a value, as ReportState does
        const event = hapEvents[JSON.stringify({ "deviceID": context.deviceID, "aid": context.aid, "iid": context.liid })];
        delete event["0"];
        delete event["1"];
        event.closedValue = 0;
      }
      break;
    case "Target Door State": // TargetDoorState
      if (context.options.door) {
        cookie["SetMode"] = messages.cookie(context); // Open
        reportState.push(messages.reportState("Alexa.ModeController", context));
        // reportState.push(messages.reportState("Alexa.RangeController", context));
        // cookie["SetRangeValue"] = messages.cookie(context);
        // cookie["AdjustRangeValue"] = messages.cookie(context);
      } else {
        reportState.push(messages.doorReportState("Alexa.PowerController", context));
        cookie["TurnOn"] = messages.cookieV(0, context); // Open
        cookie["TurnOff"] = messages.cookieV(1, context); // Closed
      }
      break;
    case "Contact Sensor State": // Contact Sensor State
    case "Occupancy Detected": // Occupany Sensor
      reportState.push(messages.reportState("Alexa.ContactSensor", context));
      // Characteristic.ContactSensorState.CONTACT_DETECTED = 0;
      // Characteristic.ContactSensorState.CONTACT_NOT_DETECTED = 1;

      // DETECTED means the sensor is open and the two pieces of the sensor are not in contact with each other. For example, a window has been opened.
      // NOT_DETECTED means the sensor is closed and the two pieces of the sensor are in contact with each other.

      // I think that Alexa and Apple are backwards

      hapEvents[JSON.stringify({
        "deviceID": context.deviceID,

        "aid": context.aid,
        "iid": context.liid
      })] = {
        "endpointID": context.endpointID,
        "friendlyName": context.name,
        "1": "DETECTED", // Aka open for Alexa
        "0": "NOT_DETECTED",
        "template": "ContactSensor"
      };
      break;
    case "Smoke Detected": // Smoke Sensor
    case "Carbon Monoxide Detected": // Carbon Monoxide Sensor
    case "Leak Detected": // Leak Sensor
      // Publish these sensors as contact sensors so they can trigger Alexa routines
      // Value 1 = detected, Value 0 = not detected
      if (context.options.alexaAlertSensors) {
        reportState.push(messages.reportState("Alexa.ContactSensor", context));
        hapEvents[JSON.stringify({
          "deviceID": context.deviceID,

          "aid": context.aid,
          "iid": context.liid
        })] = {
          "endpointID": context.endpointID,
          "friendlyName": context.name,
          "1": "DETECTED", // Smoke/CO/Leak detected maps to contact open
          "0": "NOT_DETECTED",
          "template": "ContactSensor"
        };
      }
      break;
    case "Programmable Switch Event": // aka Doorbell
      // debug("PSE", context.service, context);
      if (context.service === 'Doorbell') { // Only for PSE's that are part of the Doorbell service
        hapEvents[JSON.stringify({
          "deviceID": context.deviceID,

          "aid": context.aid,
          "iid": context.liid
        })] = {
          "endpointID": context.endpointID,
          "friendlyName": context.name,
          "0": "DETECTED", // Aka open for Alexa
          "1": "NOT_DETECTED",
          "template": "DoorbellEventSource"
        };
      }
      break;
    case "Color Temperature": // Color Temperature
      reportState.push(messages.reportState("Alexa.ColorTemperatureController", context));
      cookie["IncreaseColorTemperature"] = messages.cookie(context);
      cookie["DecreaseColorTemperature"] = messages.cookie(context);
      cookie["SetColorTemperature"] = messages.cookie(context);
      break;
    case "Target Position": // WindowCoverings Target Position
      // debug(devices);
      if (context.options.blind) {
        reportState.push(messages.reportState("Alexa.RangeController", context));
        cookie["SetRangeValue"] = messages.cookie(context);
        cookie["AdjustRangeValue"] = messages.cookie(context);
      } else {
        reportState.push(messages.reportState("Alexa.PowerController", context));
        reportState.push(messages.reportState("Alexa.PowerLevelController", context));
        if (devices.maxValue) {
          cookie["TurnOn"] = messages.cookieV(devices.maxValue, context);
        } else {
          cookie["TurnOn"] = messages.cookieV(100, context);
        }
        if (devices.minValue) {
          cookie["TurnOff"] = messages.cookieV(devices.minValue, context);
        } else {
          cookie["TurnOff"] = messages.cookieV(0, context);
        }
        cookie["AdjustPowerLevel"] = messages.cookie(context);
        cookie["SetPowerLevel"] = messages.cookie(context);
      }
      break;
    case "Volume": // Speaker volume
      // case "91288267": // This is in the homebridge-bose-soundtouch plugin
      reportState.push(messages.reportState("Alexa.Speaker", context));
      cookie["AdjustVolume"] = messages.cookie(context);
      cookie["SetVolume"] = messages.cookie(context);
      // cookie["SetMute"] = messages.cookie(context);
      break;
    case "Preset": // Bose Sound link presets
      // case "91288267": // This is in the homebridge-bose-soundtouch plugin
      reportState.push(messages.reportState("Alexa.ChannelController", context));
      for (var i = devices.minValue; i <= devices.maxValue; i = i + devices.minStep) {
        cookie[i] = messages.cookieV(i, context);
      }
      break;
    case "Volume Selector": // Speaker volume
      // case "91288267": // This is in the homebridge-bose-soundtouch plugin
      // reportState.push(messages.reportState("Alexa.StepSpeaker", context));  // Volume Selector is read only
      cookie["AdjustVolume"] = messages.cookie(context);
      break;

    case "Mute": // Speaker volume
      // case "91288267": // This is in the homebridge-bose-soundtouch plugin
      // reportState.push(messages.reportState("Alexa.StepSpeaker", context));
      cookie["SetMute"] = messages.cookie(context);
      break;

    case "Target Temperature": // Target Temperature
      reportState.push(messages.reportState("Alexa.ThermostatControllertargetSetpoint", context));
      // cookie["SetTargetTemperature"] = messages.cookie(context);
      cookie["targetSetpoint"] = messages.cookie(context);
      break;
    case "Heating Threshold Temperature": // Target Temperature
      // reportState.push(messages.reportState("Alexa.ThermostatController", context));
      reportState.push(messages.reportState("Alexa.ThermostatControllerlowerSetpoint", context));
      cookie["lowerSetpoint"] = messages.cookie(context);
      break;
    case "Cooling Threshold Temperature": // Target Temperature
      // reportState.push(messages.reportState("Alexa.ThermostatController", context));
      reportState.push(messages.reportState("Alexa.ThermostatControllerupperSetpoint", context));
      cookie["upperSetpoint"] = messages.cookie(context);
      // issue #312 - target setpoint missing from heater / cooler devices
      // Issue #572 - requesting status multiple times from the same iid triggers an error
      // if (context.type === '000000BC') {
      //  reportState.push(messages.reportState("Alexa.ThermostatControllertargetSetpoint", context));
      //  cookie["targetSetpoint"] = messages.cookie(context);
      // }
      break;
    case "Target Heating Cooling State":
      // debug('Target Heating Cooling State', context, this);
      if (context.options.thermostatTurnOn) {
        cookie["TurnOn"] = messages.cookieV(context.options.thermostatTurnOn, context);  // Defaults to That command does not work
      }
      cookie["TurnOff"] = messages.cookieV(0, context);	// OFF
      reportState.push(messages.reportState("Alexa.ThermostatControllerthermostatMode", context));
      // reportState.push(messages.reportState("Alexa.ThermostatController", context));
      // Characteristic.TargetHeatingCoolingState.OFF = 0;
      // Characteristic.TargetHeatingCoolingState.HEAT = 1;
      // Characteristic.TargetHeatingCoolingState.COOL = 2;
      // Characteristic.TargetHeatingCoolingState.AUTO = 3;
      cookie["thermostatMode"] = messages.cookie(context);
      Object.entries({ OFF: 0, HEAT: 1, COOL: 2, AUTO: 3 }).forEach(([mode, value]) => {
        if (_isValidValue(value, devices)) {
          cookie["thermostatMode" + mode] = messages.cookieV(value, context);
        }
      });
      break;
    case "Target Heater-Cooler State":
    case "Target Heater Cooler State":
      // Characteristic.TargetHeaterCoolerState.AUTO = 0;
      // Characteristic.TargetHeaterCoolerState.HEAT = 1;
      // Characteristic.TargetHeaterCoolerState.COOL = 2;
      // There is no OFF, that is Active = 0.  And setting a mode also needs Active = 1
      reportState.push(Object.assign(messages.reportState("Alexa.ThermostatControllerthermostatMode", context), { "activeIid": context.activeIid }));
      cookie["thermostatMode"] = messages.cookie(context);
      cookie["thermostatModeOFF"] = messages.cookieV(0, Object.assign({}, context, { liid: context.activeIid }));
      Object.entries({ HEAT: 1, COOL: 2, AUTO: 0 }).forEach(([mode, value]) => {
        if (_isValidValue(value, devices)) {
          cookie["thermostatMode" + mode] = JSON.stringify(Object.assign(JSON.parse(messages.cookieV(value, context)), { "activeIid": context.activeIid }));
        }
      });
      break;
    case "Current Heating Cooling State":
      // Alexa doesn't report Furnace state.  Issue # 312
      // reportState.push(messages.reportState("Alexa.ThermostatControllerthermostatMode", context));
      // Characteristic.CurrentHeatingCoolingState.OFF = 0;
      // Characteristic.CurrentHeatingCoolingState.HEAT = 1;
      // Characteristic.CurrentHeatingCoolingState.COOL = 2;
      // cookie["thermostatMode"] = messages.cookie(context);
      break;
    case "Lock Current State":
      reportState.push(messages.reportState("Alexa.LockController", context));
      break;
    case "Lock Target State":
      // reportState.push(messages.reportState("Alexa.LockController", context));
      cookie["Lock"] = messages.cookieV(1, context);
      cookie["Unlock"] = messages.cookieV(0, context);
      break;
    case "Remote Key":
      /*
      Characteristic.RemoteKey.REWIND = 0;
      Characteristic.RemoteKey.FAST_FORWARD = 1;
      Characteristic.RemoteKey.NEXT_TRACK = 2;
      Characteristic.RemoteKey.PREVIOUS_TRACK = 3;
      Characteristic.RemoteKey.ARROW_UP = 4;
      Characteristic.RemoteKey.ARROW_DOWN = 5;
      Characteristic.RemoteKey.ARROW_LEFT = 6;
      Characteristic.RemoteKey.ARROW_RIGHT = 7;
      Characteristic.RemoteKey.SELECT = 8;
      Characteristic.RemoteKey.BACK = 9;
      Characteristic.RemoteKey.EXIT = 10;
      Characteristic.RemoteKey.PLAY_PAUSE = 11;
      Characteristic.RemoteKey.INFORMATION = 15;
      */
      // "Play", "Pause", "Stop", "Next", "Previous"
      //      console.log("Remote Key", context);
      cookie["Pause"] = messages.cookieV(11, context);
      cookie["Play"] = messages.cookieV(8, context);
      cookie["Stop"] = messages.cookieV(9, context);
      if (context.options.enhancedSkip === true && context.info.Manufacturer === 'Apple Inc.') {
        cookie["Next"] = messages.cookieV(8, context);
      } else {
        cookie["Next"] = messages.cookieV(7, context);
      }
      cookie["Previous"] = messages.cookieV(6, context);
      break;
    default:
    // debug("Missing Characteristic '%s' %s - %s", description, context.name, context.function);
  }
  // debug("HP", hapEvents, hapEvents.length);
  return ({
    cookie: cookie,
    reportState: reportState,
    hapEvents: hapEvents
  });
}
