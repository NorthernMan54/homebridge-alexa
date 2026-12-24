// var debug = require('debug')('alexa:Accessory');
var Service = require('./Service.js').Service;
var messages = require('./messages.js');

module.exports = {
  Accessory: Accessory
};

const CAMERA_SIDE_SERVICES = [
  "00000112", // Microphone
  "00000113", // Speaker
  "00000204", // Camera Recording Management
  "0000021A", // Camera Operating Mode
  "00000129" // Data Stream Transport Management
];
const MOTION_SENSOR = "00000085";
const SPEAKER = "00000113";


/*
 * Homebridges -> Homebridge -> Accessory -> Service -> Characteristic
 */

function Accessory(devices, context) {
  // debug("Accessory", devices);
  this.aid = devices.aid;
  this.deviceID = context.deviceID;
  this.homebridge = context.homebridge;
  this.id = context.id;
  this.options = context.options;
  this.endpointIDs = context.endpointIDs;
  this.services = {};
  this.playback = false;
  this.television = false;
  this.link = [];
  devices.services.forEach(function (element) {
    // debug("Service", element);
    switch (element.type.substring(0, 8)) {
      case "0000003E": // Accessory Information
        this.info = information(element.characteristics);
        this.name = this.info.Name;
        break;
      default:
        if (!this.info) {
          this.name = "Unknown";
          this.info = {};
          this.info.Manufacturer = "Unknown";
          this.info.Name = "Unknown";
        }
        var service = new Service(element, this);
        if (["00000110", "00008031"].includes(element.type.substring(0, 8))) {
          this.hasCameraStream = true; // set even with cameras off, so the camera's speaker is still dropped
        }
        // debug("New", service);
        // if (service.service) {
        this.services[service.iid] = service;
        // }
        if (service.playback) {
          this.playback = true;
        }
        // debug("New", service.service);
        if (service.service === "Television") {
          // debug("Found TV", service.iid);
          this.television = true;
        }
        if (service.linked) {
          this.link[service.iid] = service.linked;
        }
        if (service.camera) {
          // A camera publishes one RTP Stream Management service per stream it can run at once; Alexa needs one.
          if (this.camera) {
            service.camera = undefined;
          } else {
            this.camera = service;
          }
        }
        if (service.service === "Doorbell") {
          this.doorbell = service;
        }
    }
  }.bind(this));
  if (this.camera && this.camera.camera.form === "tiers" && Object.values(this.services).some(service => service.type === SPEAKER)) {
    this.camera.camera.speaker = true; // an iOS 27 camera that can be talked to
  }
  if (this.camera || this.hasCameraStream) {
    // A camera's own controls would otherwise become Alexa devices sharing its name: its microphone as a speaker,
    // and its recording switch as a plug that "turn off" would flip. The camera endpoint is the device.
    for (const iid in this.services) {
      // The camera's motion sensor shares its name too, so it's only published when the camera itself isn't. One with a
      // name of its own, such as a person detection sensor, is kept.
      const service = this.services[iid];
      if (CAMERA_SIDE_SERVICES.includes(service.type) || (this.camera && service.type === MOTION_SENSOR && service.name === this.camera.name)) {
        delete this.services[iid];
      }
    }
  }
  // debug("Services.setup", this.name, this.services.length);
}

Accessory.prototype.toList = function (context) {
  var list = [];
  context.aid = this.aid;
  context.name = this.info.Name;
  context.manufacturer = this.info.Manufacturer;
  for (var index in this.services) {
    var service = this.services[index].toList(context);
    if (service) {
      list = list.concat(service);
    }
  }

  // debug("opt",context.opt,list.length);
  return (list);
};

Accessory.prototype.toAlexa = function (context) {
  var list = [];
  context.aid = this.aid;
  context.name = this.info.Name;
  context.manufacturer = this.info.Manufacturer;
  // debug("toAlexa", context.name, this.services.length);
  if (this.television) {
    var television, speaker;
    var inputs = [];
    for (var index in this.services) {
      var service = this.services[index];
      if (service.service === "Television") {
        // this.tvService = service.toAlexa(context);
        television = service.toAlexa(context);
      } else if (service.service === "Speaker") {
        speaker = service.toAlexa(context);
      } else if (service.service === "Input Source") {
        // debug("toAlexa", service.toAlexa(context));
        // Identifier is optional in HomeKit, and an input without one can't be selected
        if (service.characteristics["Identifier"]) {
          inputs = inputs.concat(service.toAlexa(context).cookie);
        }
      }
    }
    if (speaker) {
      messages.mergeCookies(television.cookie, speaker.cookie);
      messages.mergeCapabilities(television.capabilities, speaker.capabilities);
    }
    if (inputs.length > 0 && television) {
      // debug("Television", messages.lookupCapabilities("ChannelController", this.options, inputs));
      // debug("inputs && television", context.name, inputs.length, television);
      inputs = flatten(inputs);
      // debug("inputs && television", context.name);
      messages.mergeInputCookies(television.cookie, inputs);
      messages.mergeCapabilities(television.capabilities, messages.lookupCapabilities("Input Source", this.options, inputs));
      messages.mergeCapabilities(television.capabilities, messages.lookupCapabilities("ChannelController", this.options, inputs));
    }
    if (television) {
      // debug("Adding", service.name, alexa);
      list = list.concat(television);
    }
  }

  for (const index in this.services) {
    const service = this.services[index];
    if ((this.television && service.service === "Speaker") || service.service === "Television" || service.service === "Input Source") {
      // Skip television accessories
    } else if (service.name === "Alexa" && service.service === "Contact Sensor" && service.info.Manufacturer === "homebridge-alexa") {
      // Skip the Alexa contact sensors made by the plugin
    } else if (service === this.camera && this.doorbell) {
      // Exposed as part of the doorbell's endpoint
    } else if (service === this.doorbell && this.camera) {
      // A video doorbell: one endpoint, keeping the doorbell's endpointId so existing routines keep working
      const doorbell = service.toAlexa(context);
      const camera = this.camera.toAlexa(context);
      if (doorbell && camera) {
        doorbell.cookie["Camera"] = JSON.stringify(Object.assign(JSON.parse(camera.cookie["Camera"]), { "name": doorbell.friendlyName }));
        messages.mergeCookies(doorbell.cookie, { "ReportState": camera.cookie["ReportState"] });
        doorbell.capabilities = doorbell.capabilities.concat(camera.capabilities.filter(capability => capability.interface !== "Alexa"));
        doorbell.displayCategories = ["CAMERA", "DOORBELL"];
      }
      const endpoint = doorbell || camera;
      if (endpoint) {
        list = list.concat(endpoint);
      }
    } else {
      var alexa = service.toAlexa(context);
      if (alexa) {
        list = list.concat(alexa);
      }
    }
  }

  // debug("opt",context.opt,list.length);
  return (list);
};

Accessory.prototype.toCookie = function (characteristic, context) {
  var list;
  context.aid = this.aid;
  context.name = this.info.Name;
  context.manufacturer = this.info.Manufacturer;
  for (var index in this.services) {
    var service = this.services[index].toCookie(characteristic, context);
    if (service) {
      list = service;
    }
  }

  // debug("opt",context.opt,list.length);
  return (list);
};

function information(characteristics) {
  var result = {};
  characteristics.forEach(function (characteristic) {
    if (characteristic.description) {
      var key = characteristic.description.replace(/ /g, '').replace(/\./g, '_');
      result[key] = characteristic.value;
    }
  });

  // Issue #325 missing manufacturer breaks alexa
  if (!result.Manufacturer) {
    result.Manufacturer = "Missing Manufacturer";
  }
  // debug("information", result);
  return result;
}

function flatten(data) {
  var result = {};

  function recurse(cur, prop) {
    if (Object(cur) !== cur) {
      result[prop] = cur;
    } else if (Array.isArray(cur)) {
      for (var i = 0, l = cur.length; i < l; i++)
        recurse(cur[i], prop);
      if (l == 0)
        result[prop] = [];
    } else {
      var isEmpty = true;
      for (var p in cur) {
        isEmpty = false;
        recurse(cur[p], prop ? prop + "." + p : p);
      }
      if (isEmpty && prop)
        result[prop] = {};
    }
  }
  recurse(data, "");
  delete result["Channel"];
  delete result["ReportState"];
  return result;
}
