**Troubleshooting Tips**

<!--ts-->
* [Initial Setup](#initial-setup)
   * [[Alexa] ERROR: ( homebridge-alexa) Login to homebridge.ca failed, please validate your credentials in config.json and restart homebridge.](#alexa-error--homebridge-alexa-login-to-homebridgeca-failed-please-validate-your-credentials-in-configjson-and-restart-homebridge)
      * [- Bad login or password in your config.json for https://www.homebridge.ca](#--bad-login-or-password-in-your-configjson-for-httpswwwhomebridgeca)
   * [[Alexa] ERROR: ( homebridge-alexa) You have an issue with your installation, please review the README.](#alexa-error--homebridge-alexa-you-have-an-issue-with-your-installation-please-review-the-readme)
      * [- Cloud Server DDOS Protection has blocked your IP address](#--cloud-server-ddos-protection-has-blocked-your-ip-address)
      * [- Multiple copies of homebridge-alexa on your network](#--multiple-copies-of-homebridge-alexa-on-your-network)
      * [- VPN Software interfering with homebridge-alexa to homebridge.ca communications](#--vpn-software-interfering-with-homebridge-alexa-to-homebridgeca-communications)
   * [[Alexa] ERROR: ( homebridge-alexa) Stopping Home Skill connection due to excessive reconnects, please review the README.](#alexa-error--homebridge-alexa-stopping-home-skill-connection-due-to-excessive-reconnects-please-review-the-readme)
   * [[Alexa] WARNING: Duplicate device name xxxxx](#alexa-warning-duplicate-device-name-xxxxx)
* [Initial Setup Messages from DEBUG mode](#initial-setup-messages-from-debug-mode)
   * [alexaHAP HAP Discover failed ... is not running in insecure mode](#alexahap-hap-discover-failed--is-not-running-in-insecure-mode)
   * [HAP Discover failed ..... error code 470](#hap-discover-failed--error-code-470)
   * [Upgraded from old version and am seeing this error message](#upgraded-from-old-version-and-am-seeing-this-error-message)
   * [[Alexa] ERROR: HAP Discovery failed, please review config](#alexa-error-hap-discovery-failed-please-review-config)
   * [alexaLocal ERROR: connect ECONNREFUSED 35.169.132.61:1883 -&gt;  ECONNREFUSED](#alexalocal-error-connect-econnrefused-35169132611883----econnrefused)
   * [alexaLocal error { Error: connect ECONNREFUSED 35.169.132.61:8883](#alexalocal-error--error-connect-econnrefused-35169132618883)
* [Device Discovery](#device-discovery)
   * [Device discovery fails and the plugin logs show no issues.](#device-discovery-fails-and-the-plugin-logs-show-no-issues)
   * [Device discovery fails, and this message is in the logs ERROR: Empty accessory name, parsing failed.](#device-discovery-fails-and-this-message-is-in-the-logs-error-empty-accessory-name-parsing-failed)
   * [Device discovery fails, and this message is in the logs ERROR: Maximum devices/accessories of 300 exceeded.](#device-discovery-fails-and-this-message-is-in-the-logs-error-maximum-devicesaccessories-of-300-exceeded)
   * [Device discovery fails, and this message is in the logs ERROR: Parsing failed, duplicate endpointID.](#device-discovery-fails-and-this-message-is-in-the-logs-error-parsing-failed-duplicate-endpointid)
   * [After restarting homebridge Alexa can't find devices and needs to discover them again.  Or you have duplicate devices in Alexa](#after-restarting-homebridge-alexa-cant-find-devices-and-needs-to-discover-them-again--or-you-have-duplicate-devices-in-alexa)
* [Controlling devices](#controlling-devices)
   * [[Alexa] PowerController TurnOff 192.168.1.226 51826 undefined Error: Homebridge auth failed, invalid PIN](#alexa-powercontroller-turnoff-1921681226-51826-undefined-error-homebridge-auth-failed-invalid-pin)
* [Event error messages](#event-error-messages)
   * [[Alexa] WARNING: ( homebridge-alexa) Dropped event message, message rate too high.](#alexa-warning--homebridge-alexa-dropped-event-message-message-rate-too-high)
   * [ERROR:  Error: getAccessToken No data Error: XXXXXXXXXX](#error--error-getaccesstoken-no-data-error-xxxxxxxxxx)
   * [ERROR:  Error: getAccessToken Token not found](#error--error-getaccesstoken-token-not-found)
      * [Unsuccessful event message ( No event gateway token )](#unsuccessful-event-message--no-event-gateway-token-)
      * [Successful event message being sent to Alexa](#successful-event-message-being-sent-to-alexa)
   * [[Alexa] ERROR:  Event gateway token refresh error: 400](#alexa-error--event-gateway-token-refresh-error-400)
* [Cameras](#cameras)
   * [Cameras don't appear in the Alexa app](#cameras-dont-appear-in-the-alexa-app)
   * [Live view keeps loading, then fails](#live-view-keeps-loading-then-fails)
   * [Camera video lost on Linux (UDP receive buffer)](#camera-video-lost-on-linux-udp-receive-buffer)
   * [Live view has no sound](#live-view-has-no-sound)
   * [Camera debug logs](#camera-debug-logs)
<!--te-->

# Initial Setup


## [Alexa] ERROR: ( homebridge-alexa) Login to homebridge.ca failed, please validate your credentials in config.json and restart homebridge.

### - Bad login or password in your config.json for https://www.homebridge.ca

## [Alexa] ERROR: ( homebridge-alexa) You have an issue with your installation, please review the README.

This message is triggered when the plugin repeatably has an issue connecting to the homebridge.ca cloud server. After 5 connection failures this message appears.

Known possible causes:

### - Cloud Server DDOS Protection has blocked your IP address

If the cloud server detects multiple connection attempts from your IP address in a short period of time, the cloud service will prevent access from your IP Address for a few minutes.  To recover from this condition you need to stop the plugin for 5 minutes, then start it again.  Easiest method of clearing the issue is to turn off your RPI for 5 minutes, then turn it on again.

### - Multiple copies of homebridge-alexa on your network
### - VPN Software interfering with homebridge-alexa to homebridge.ca communications

Please note, this message appears every 5 times the skill needs to reconnect to the skill cloud backend, so the message may occasionally appear.

## [Alexa] ERROR: ( homebridge-alexa) Stopping Home Skill connection due to excessive reconnects, please review the README.

Due to configuration or other issues

Versions before 0.11.3 stopped for good after 1,000 reconnects and needed a restart. From 0.11.3 the plugin keeps trying, doubling the wait after every three failed attempts. After a long outage, restart the plugin to reconnect right away.

## [Alexa] WARNING: Duplicate device name xxxxx

Some of your devices have duplicate names, and will need to be edited and the Alexa App before using.

# Initial Setup Messages from DEBUG mode

## alexaHAP HAP Discover failed ... is not running in insecure mode

```
alexaHAP HAP Discover failed Bart-Dev http://192.168.1.231:51826 homebridge is not running in insecure mode with -I
```

Your homebridge instance is running without the -I option set.

## HAP Discover failed ..... error code 470

These are other HomeKit devices on your network, that are not compatible with homebridge-alexa.  These errors can be ignored.

```
alexaHAP HAP Discover failed Philips hue - 6C4C68 http://192.168.2.38:8080 error code 470 +282ms
alexaHAP HAP Discover failed iDevices Switch http://192.168.2.2:80 error code 470 +61ms
```

## Upgraded from old version and am seeing this error message

```
Mär 10 19:01:49 homebridge homebridge[8313]: /usr/local/lib/node_modules/homebridge/node_modules/hap-nodejs/lib/util/ssdp.js:216
Mär 10 19:01:49 homebridge homebridge[8313]: return (config.username)
Mär 10 19:01:49 homebridge homebridge[8313]: ^
Mär 10 19:01:49 homebridge homebridge[8313]: TypeError: Cannot read property 'username' of undefined
Mär 10 19:01:49 homebridge homebridge[8313]: at Object.getHueBridgeMac (/usr/local/lib/node_modules/homebridge/node_modules/hap-nodejs/lib/util/ssdp.js:216:20)
Mär 10 19:01:49 homebridge homebridge[8313]: at _getUniqueid (/usr/local/lib/node_modules/homebridge/node_modules/hap-nodejs/lib/util/hue.js:373:20)
```

If you have upgraded from the non-skill version to the skill based version you need to tell Alexa to forget all your old devices.

## [Alexa] ERROR: HAP Discovery failed, please review config

Possible causes:

1 - Discovery of your homebridge instances failed, please confirm that you have added the -I to the homebridge command line.

2 - Discovery is working, but you don't have any devices that are supported by homebridge-alexa.


## alexaLocal ERROR: connect ECONNREFUSED 35.169.132.61:1883 ->  ECONNREFUSED

Cloud Server DDOS Protection has blocked your IP address

If the cloud server detects multiple connection attempts from your IP address in a short period of time, the cloud service will prevent access from your IP Address for a few minutes.  To recover from this condition you need to stop the plugin for 5 minutes, then start it again.  Easiest method of clearing the issue is to turn off your RPI for 5 minutes, then turn it on again.

## alexaLocal error { Error: connect ECONNREFUSED 35.169.132.61:8883

When message has port 8883, this error is a future expansion option, and can be ignored

```
alexaLocal error { Error: connect ECONNREFUSED 35.169.132.61:8883
at TCPConnectWrap.afterConnect [as oncomplete] (net.js:1191:14)
errno: 'ECONNREFUSED',
code: 'ECONNREFUSED',
syscall: 'connect',
address: '35.169.132.61',
port: 8883 } +179ms
alexaLocal offline +8ms
```

This is for a future feature enhancement, and can be ignored.

# Device Discovery

## Device discovery fails and the plugin logs show no issues.

1 - Using just the website/app without an Alexa device does not work.

2 - If device discovery is not working, and you have no errors.  Trying relinking the skill in the Alexa App.  To relink the skill, first 'Disable Skill', then 'Enable' skill.

In the plugin debug logs, when a discovery request is received by the plugin it looks like this

```
[2018-3-12 19:10:33] [Alexa] alexaDiscovery - returned 36 devices
```

## Device discovery fails, and this message is in the logs `ERROR: Empty accessory name, parsing failed.`

Alexa requires each accessory to have a name, please update your plugin config so that every accessory has a name.

## Device discovery fails, and this message is in the logs `ERROR: Maximum devices/accessories of 300 exceeded.`

Amazon only supports a maximum of 300 devices per skill.  Please see further details here https://developer.amazon.com/docs/device-apis/alexa-discovery.html#response


## Device discovery fails, and this message is in the logs `ERROR: Parsing failed, duplicate endpointID.`

The likely cause of this error is a duplicate accessory name.  Please adjust your devices names in your plugins config.json.

## After restarting homebridge Alexa can't find devices and needs to discover them again.  Or you have duplicate devices in Alexa

Homebridge-Alexa needs to have a consistent port number for homebridge, please ensure your config.json for each homebridge instance contains a port number.

# Controlling devices

## [Alexa] PowerController TurnOff 192.168.1.226 51826 undefined Error: Homebridge auth failed, invalid PIN

Your homebridge access pin is incorrect, please set the PIN as part of the config.  See here

https://github.com/NorthernMan54/homebridge-alexa#optional-parameters

# Event error messages

##  [Alexa] WARNING: ( homebridge-alexa) Dropped event message, message rate too high.

Events from your contact or motion sensors are sending updates faster than the Alexa backend can handle.  Maximum rate is 1 message every 10 seconds, any faster and the messages will be dropped and forwarded to Alexa.

## ERROR:  Error: getAccessToken No data Error: XXXXXXXXXX
## ERROR:  Error: getAccessToken Token not found

This occurs if your homebridge-alexa account is not enabled to send events. To enable your account for events, please disable the Alexa Homebridge skill and enable the skill again.  This will register your account for events.

If your homebridge-alexa account was created after Feb 15, 2019, and your receiving this message, please raise an issue.

### Unsuccessful event message ( No event gateway token )

```
Feb 16 13:19:44 raj homebridge[2088]: 2019-02-16T18:19:44.123Z alexaActions Event {"host":"192.168.1.253","port":51826,"aid":13,"iid":16,"status":false}
Feb 16 13:19:44 raj homebridge[2088]: 2019-02-16T18:19:44.125Z alexaLocal Sending message {"context":{},"event":{"header":{"messageId":"e53c5dd3-b8a8-45e8-bb9a-b7f78e474baf","namespace":"Alexa","name":"ChangeReport","payloadVersion":"3"},"endpoint":{"endpointId":"Q0M6MjI6M0Q6RTM6Q0Y6MzItUmFqLVdTU0VOU09SLVBvcmNoIE1vdGlvbi0wMDAwMDA4NS0wMDAwLTEwMDAtODAwMC0wMDI2QkI3NjUyOTE="},"payload":{"change":{"cause":{"type":"PHYSICAL_INTERACTION"},"properties":[{"namespace":"Alexa.MotionSensor","name":"detectionState","value":"NOT_DETECTED","timeOfSample":"2019-02-16T18:19:44.123Z","uncertaintyInMilliseconds":500}]}}}}
Feb 16 13:19:46 raj homebridge[2088]: 2019-02-16T18:19:46.177Z alexaLocal Emitting System
Feb 16 13:19:46 raj homebridge[2088]: [2/16/2019, 1:19:46 PM] [Alexa] ERROR:  Error: getAccessToken No data Error: Northern.Man54
```

### Successful event message being sent to Alexa

This is from my homebridge-wssensor plugin YMMV

```
Feb 16 14:29:05 raj homebridge[2088]: Sat, 16 Feb 2019 19:29:05 GMT websocket on.message: ::ffff:192.168.1.13 { "Hostname": "NODE-2BA0FF", "Model": "BME-MS", "Version": "2.0", "Firmware": "2.1.0", "Data": { "Temperature": -1.68, "Humidity": 60.978, "Moisture": 0, "Status": 0, "Barometer": 998.206, "Dew": -8.22, "Motion": 1, "MotionStatus": 0  }}
Feb 16 14:29:05 raj homebridge[2088]: Sat, 16 Feb 2019 19:29:05 GMT EventedHTTPServer [::ffff:192.168.1.65] Sending HTTP event '13.10' with data: {"characteristics":[{"aid":13,"iid":10,"value":-1.6}]}
Feb 16 14:29:05 raj homebridge[2088]: Sat, 16 Feb 2019 19:29:05 GMT EventedHTTPServer [::ffff:192.168.1.253] Sending HTTP event '13.16' with data: {"characteristics":[{"aid":13,"iid":16,"value":true}]}
Feb 16 14:29:05 raj homebridge[2088]: Sat, 16 Feb 2019 19:29:05 GMT EventedHTTPServer [::ffff:192.168.1.65] Sending HTTP event '13.16' with data: {"characteristics":[{"aid":13,"iid":16,"value":true}]}
Feb 16 14:29:05 raj homebridge[2088]: Sat, 16 Feb 2019 19:29:05 GMT EventedHTTPServer [::ffff:192.168.1.70] Sending HTTP event '13.16' with data: {"characteristics":[{"aid":13,"iid":16,"value":true}]}
Feb 16 14:29:05 raj homebridge[2088]: Sat, 16 Feb 2019 19:29:05 GMT EventedHTTPServer [fe80::cd6:6862:b69f:44d2] Sending HTTP event '13.16' with data: {"characteristics":[{"aid":13,"iid":16,"value":true}]}
Feb 16 14:29:05 raj homebridge[2088]: 2019-02-16T19:29:05.098Z hapClient Event { host: '192.168.1.253',
Feb 16 14:29:05 raj homebridge[2088]: port: 51826,
Feb 16 14:29:05 raj homebridge[2088]: aid: 13,
Feb 16 14:29:05 raj homebridge[2088]: iid: 16,
Feb 16 14:29:05 raj homebridge[2088]: status: true }
Feb 16 14:29:05 raj homebridge[2088]: 2019-02-16T19:29:05.101Z alexaActions Event {"host":"192.168.1.253","port":51826,"aid":13,"iid":16,"status":true}
Feb 16 14:29:05 raj homebridge[2088]: 2019-02-16T19:29:05.107Z alexaLocal Sending message {"context":{},"event":{"header":{"messageId":"6efb7ccb-1720-4f79-9552-9c27f9b27bec","namespace":"Alexa","name":"ChangeReport","payloadVersion":"3"},"endpoint":{"endpointId":"Q0M6MjI6M0Q6RTM6Q0Y6MzItUmFqLVdTU0VOU09SLVBvcmNoIE1vdGlvbi0wMDAwMDA4NS0wMDAwLTEwMDAtODAwMC0wMDI2QkI3NjUyOTE="},"payload":{"change":{"cause":{"type":"PHYSICAL_INTERACTION"},"properties":[{"namespace":"Alexa.MotionSensor","name":"detectionState","value":"DETECTED","timeOfSample":"2019-02-16T19:29:05.103Z","uncertaintyInMilliseconds":500}]}}}}
```

## [Alexa] ERROR:  Event gateway token refresh error: 400

Your event gateway authorization needs a manual refresh, this is required in order to utilize events from Motion and Contact sensors in routines.  In the Amazon Alexa app, please "Disable Skill" and "Enable" the skill, and re-enter your password.

# Cameras

## Cameras don't appear in the Alexa app

* Check `cameras` is turned on ( **Cameras (experimental)** under Optional Settings ), restart Homebridge and ask Alexa to discover devices again.
* A camera shows up whether its plugin publishes it in the standard form or the new iOS 27 form.
* A video doorbell shows as one device with the doorbell's name, not as a separate camera.

## Live view keeps loading, then fails

Each failed live view logs two lines naming the camera: what HAP-NodeJS or the network actually reported, then what the plugin makes of it.  Each live view that played logs one line when it ends, for example `Driveway camera: live view ended after 14 s (2881 video packets, 0 lost from the camera, 0 missed by Alexa, 4 keyframes, 0 keyframe requests)`: lost packets point at the camera side, packets missed by Alexa at the network to Alexa.

* `can't reach the camera's Homebridge` - the Homebridge running the camera wasn't found on the network: check it is running, and in insecure mode ( `-I` ) like every other device.
* `the camera's Homebridge refused the request` ( HTTP 470 or HAP status -70401 ) - the camera's Homebridge isn't running in insecure mode, or its PIN doesn't match the `pin` setting.
* `the camera's Homebridge didn't set up a stream` ( `Setup Endpoints answered status 2` ) - the camera plugin couldn't start a stream; check that Homebridge's own log.
* `the camera is already streaming to as many viewers as it can` ( status 1 ) - close another live view, in the Home app or on another Echo, and try again.
* `streaming is turned off for this camera in the Home app` ( `Active = 0` ) - turn the camera's streaming back on in the Home app.
* `the camera didn't start the stream` ( `RTP Streaming Control answered status ...` ) - an iOS 27 camera refused to start its tier; check that Homebridge's own log.
* `this camera streams HEVC, which needs ffmpeg to convert for Alexa` - an iOS 27 camera needs ffmpeg with libx264; see the AAC-ELD note below about installing `ffmpeg-for-homebridge`.
* `Camera video converter: <encoder> failed, using libx264` - the hardware video encoder didn't work, so iOS 27 cameras are converted on the CPU from then on.
* `no video from the camera for 10 s` / `the camera stopped streaming` - a live view that was working lost the camera's video ( its Homebridge stopped, the camera plugin crashed or the network dropped ), so the plugin ended it rather than leave a frozen picture.
* `Alexa couldn't decode the video for 10 s` - the Echo kept asking for a keyframe and never got one it could use, so the plugin ended the view rather than leave it loading.  The line after it says why:
  * `the camera's keyframes are lost before they reach homebridge-alexa: its ... KB UDP receive buffer is too small` - see [Camera video lost on Linux](#camera-video-lost-on-linux-udp-receive-buffer) below.
  * `the camera's video is reaching homebridge-alexa with gaps` - video is being lost between the camera's Homebridge and this one; check the network between them.
  * `the camera's video reached homebridge-alexa intact, but Alexa couldn't decode it` - the camera's video format, or the network path to Alexa.
* `Alexa couldn't connect to this host`, `Alexa didn't connect within 30 s` or `the connection to Alexa failed mid-view` - the Echo couldn't reach your Homebridge server over UDP.  Check that your router and firewall allow outbound UDP.
* `the connection to Alexa dropped and didn't recover within 15 s` - the network between your Homebridge server and Alexa, or the Echo went offline.
* `the camera took too long to start` ( `no SDP answer within 5000 ms` ) - the camera plugin took longer than Alexa allows to start.  Try again; check the camera plugin's own logs.
* `streams H.264 level 5.1, above the level 4.1 Alexa can show; converting to 1280x720` - the camera ( or its plugin: UniFi Protect may serve its 2560x1440 channel whatever size is asked ) sends more than an Echo can decode, so the plugin converts it, using CPU on your Homebridge server.  Without this the live view loads and then says the camera isn't responding.
* `Too many camera sessions` - at most 4 live views run at once.
* No error, but the picture never starts - your Homebridge server couldn't connect to Alexa's servers.  Check that your router and firewall allow outbound UDP.

## Camera video lost on Linux (UDP receive buffer)

A camera sends each keyframe as one burst of packets.  When the camera's plugin runs on the same host as homebridge-alexa ( UniFi Protect on the same server or Docker container, for example ), or the camera sends large keyframes, the burst can arrive faster than Node.js reads it, and Linux drops what doesn't fit in the socket's receive buffer.  Without keyframes the Echo shows nothing and the log ends the view with `Alexa couldn't decode the video`.

The plugin asks for the largest buffer the kernel allows, which on a stock Linux system ( `net.core.rmem_max` of 212992 bytes ) is about 416 KB, and logs this once when that limit is low:

`Cameras: this host limits the UDP receive buffer for camera video to 416 KB ...`

That is enough for many cameras.  If live views still fail with the buffer explanation, raise the limit on the host ( not inside a Docker container: `network_mode: host` containers use the host's setting ):

```
printf 'net.core.rmem_default=4194304\nnet.core.rmem_max=8388608\n' | sudo tee /etc/sysctl.d/90-homebridge-alexa-camera.conf
sudo sysctl --system
```

`grep Udp: /proc/net/snmp` shows the host's `RcvbufErrors`: UDP packets dropped for a full receive buffer.  macOS allows a larger buffer by default and isn't affected.

## Live view has no sound

* You can only talk through a camera in the iOS 27 form that has a speaker.  Alexa may show its mic button for other cameras too, but nothing is heard at the camera.
* A camera that sends AAC-ELD audio needs ffmpeg to convert it.  `ffmpeg-for-homebridge` normally installs one, but npm 12 and later block its download unless install scripts are allowed.  Without it the plugin uses an `ffmpeg` on your PATH if it has libopus, and otherwise shows video without sound.  Reinstalling with `npm install-scripts approve ffmpeg-for-homebridge` ( or installing ffmpeg ) restores sound.

## Camera debug logs

Start Homebridge with `DEBUG=alexa:camera:*` ( or turn on the plugin's `debug` setting ) to log each live view, including every message to and from Alexa in full under `alexa:camera:messages`: the offer and answer SDPs with their ICE candidates, which show the addresses and ports each side offered. Also logged: the camera's audio codecs, when the answer was sent to Alexa, the WebRTC connection state, the route ICE chose (`route`: our candidate, then Alexa's), and packet counts when the view ends.  The logs contain your network addresses, so check them before posting them in an issue.
