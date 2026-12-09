// var debug = require('debug')('alexa:Homebridges');
var Homebridge = require('./Homebridge.js').Homebridge;
// var messageUtil = require('../util/messageUtil');
var messages = require('./messages');

module.exports = {
  Homebridges: Homebridges
};

/*
 * Homebridges -> Homebridge -> Accessory -> Service -> Characteristic
 */

function Homebridges(devices, context) {
  // debug("Homebridges", devices);
  this.homebridges = [];
  devices.forEach(function (element) {
    const instId = String(element?.instance?.txt?.id || '');
    const instMd = String(element?.instance?.txt?.md || element?.instance?.name || '');
    if (
      context.instanceDenylist?.find(x => x.toLowerCase() === instId.toLowerCase()) ||
      (context.autoExcludeSandboxes && /3d\s*digital\s*twin|virtualsmartworld|sandbox/i.test(instMd))
    ) {
      context.log(`INFO: InstanceDenyList - deny => ${instId}`);
      return;
    }
    var homebridge = new Homebridge(element, context);
    this.homebridges.push(homebridge);
  }.bind(this));
}

/**
 * Homebridges.toList - description
 *
 * @param  {type} opt description
 * @return {type}     description
 */

Homebridges.prototype.toList = function (opt) {
  var list = [];
  for (const index in this.homebridges) {
    var homebridge = this.homebridges[index];
    // list.push(homebridge.toList());
    list = list.concat(homebridge.toList(opt));
  }

  list.sort((a, b) => (a.sortName > b.sortName) ? 1 : ((b.sortName > a.sortName) ? -1 : 0));
  // debug("opt",opt,list.length);
  return (list);
};

Homebridges.prototype.toAlexa = function (opt, message) {
  var list = [];
  for (const index in this.homebridges) {
    var homebridge = this.homebridges[index];
    // list.push(homebridge.toList());
    list = list.concat(homebridge.toAlexa(opt));
  }

  list.sort((a, b) => (a.endpointId > b.endpointId) ? 1 : ((b.endpointId > a.endpointId) ? -1 : 0));
  // debug("opt",opt,list.length);
  // debug("MESSAGE", message);
  var messageId = (message ? message.directive.header.messageId : '');
  var response = {
    "event": {
      "header": {
        "namespace": "Alexa.Discovery",
        "name": "Discover.Response",
        "payloadVersion": "3",
        "messageId": messageId
      },
      "payload": {
        "endpoints": list
      }
    }
  };
  // debug("PreCombine", JSON.stringify(list, null, 2));
  if (opt.inputs) {
    response = messages.inputs(opt, response);
  }
  if (opt.channel) {
    response = messages.channel(opt, response);
  }
  if (opt.combine) {
    response = messages.combine(opt, response);
  }
  // debug("toAlexa - Done");
  return (response);
};

Homebridges.prototype.toEvents = function (endpoint) {
  // debug("toEvents");
  var list = [];
  this.homebridges.forEach(function (homebridge) {
    // debug("accessories", homebridge.accessories.length);
    for (const index in homebridge.accessories) {
      var accessory = homebridge.accessories[index];
      // debug("services", accessory.services.length);
      // accessory.services.forEach(function(service) {
      for (const index in accessory.services) {
        var service = accessory.services[index];
        // debug("characteristics", service.characteristics.length);
        if (service.name === "Alexa" && service.service === "Contact Sensor" && service.info.Manufacturer === "homebridge-alexa") {
          // Skip the Alexa contact sensors made by the plugin
        } else {
          for (const index in service.characteristics) {
            var hapEvents = service.characteristics[index].hapEvents;
            if (Object.keys(hapEvents).length > 0) {
              list = Object.assign(list, hapEvents);
              // debug("hapEvents", hapEvents, Object.keys(hapEvents).length);
              // debug("List", list);
            }
          }
        }
      }
    }
  });
  if (endpoint) {
    // debug("toEvents", endpoint, list[endpoint]);
    return list[endpoint];
  } else {
    return (list);
  }
};

/* {
  "characteristics": [{
    "aid": endpoint.aid,
    "iid": endpoint.iid,
    "ev": true
  }]
};
*/

Homebridges.prototype.findDevice = function (node) {
  var list = [];
  for (const index in this.homebridges) {
    var homebridge = this.homebridges[index];
    // list.push(homebridge.toList());
    list = list.concat(homebridge.toList());
  }
  return (list.find(x => x.uniqueId === node));
};
