# Changelog

All notable changes to this project will be documented in this file. This project uses [Semantic Versioning](https://semver.org/).

## 0.11.3 (unreleased)

## [Version 0.11.3](https://github.com/northernman54/homebridge-alexa/compare/0.11.2...0.11.3)

#### Fixes

- Error responses, such as the one for a device Homebridge doesn't know, now include the `correlationToken`. Without it the cloud service couldn't match them to the request, which then timed out.
- Alexa is no longer told a state that Homebridge doesn't know. A lock, garage door, sensor or switch without a value was reported as jammed, open, not detected or off.
- A command that sets several values, such as turning a heater on and setting its mode, is now reported as failed if any of them fails. Only the first one was checked.
- When Homebridge rejects its PIN, the PIN no longer appears in the log or in the reply to the cloud service.
- A thermostat's power state now always follows its mode. It could be reported as on while the thermostat was off.
- The plugin no longer stops for good after 1,000 reconnects. It now keeps trying, and doubles the wait after every three failed attempts, starting at about 1 minute. Restart the plugin to reconnect right away after a long outage.

#### Other Changes

- Updated `ffmpeg-for-homebridge` to 2.2.3, which moves to `tar` 8 for its security fixes.
- The plugin's tests are no longer included in the npm package.

## 0.11.2 (2027-01-01)

## [Version 0.11.2](https://github.com/northernman54/homebridge-alexa/compare/0.11.1...0.11.2)

#### Other Changes

- Added the `hb-voice-assistant` keyword, which puts the plugin in the new Voice category on the Add Plugins page of the Homebridge UI.

## 0.11.1 (2026-12-27)

## [Version 0.11.1](https://github.com/northernman54/homebridge-alexa/compare/0.11.0...0.11.1)

#### Fixes

- A malformed network discovery (mDNS) packet from a device on your local network could crash the plugin. Fixed in `bonjour-hap` 3.11.1, through `hap-node-client` 0.2.11.
- A device or bridge that vanishes without saying goodbye, for example after a power cut, is now dropped from the discovery list instead of staying in it until a restart.

#### Other Changes

- Updated `mqtt`, which connects the plugin to the cloud service, from 5.16.1 to 5.18.1, for its security and reliability fixes.
- Fixed how required settings are listed in the settings schema, and added the `supports-hap` keyword, which Homebridge's plugin checks ask for. `CloudTransport` and `deviceListHandling` are no longer marked as required, as they have defaults.

## 0.11.0 (2026-12-27)

## [Version 0.11.0](https://github.com/northernman54/homebridge-alexa/compare/0.10.0...0.11.0)

#### New Features

- **Cameras and video doorbells (experimental)** – A new setting, `cameras`, shows HomeKit cameras live on an Echo Show or Fire TV ("Alexa, show the Driveway camera"). Each camera becomes one Alexa camera, and a doorbell with a camera becomes one video doorbell that keeps its existing Alexa device, so doorbell routines keep working. The camera's microphone, speaker, recording controls and motion sensor are no longer published as separate devices ( a motion sensor with a name of its own still is, and so are all of them with `cameras` off ), so Alexa routines that use a camera's motion sensor stop working when `cameras` is on, and each camera reports whether it can stream (`Alexa.EndpointHealth`). Cameras published in the new iOS 27 form are supported, their HEVC video converted to H.264 with Homebridge's ffmpeg (needs HAP-NodeJS 2.4.0 or later, which Homebridge 2.6.0 includes). Video is passed through untouched over WebRTC. The camera's audio is included: Opus is passed through, and AAC-ELD is converted to Opus with Homebridge's ffmpeg. Live views use only the network interface toward the internet, so Docker bridges and VPN interfaces aren't offered to Alexa. On Linux, a live view asks for a larger UDP receive buffer so keyframes from a camera on the same host aren't dropped, and one Alexa can't decode ends with the reason ( see Troubleshooting ).

- **Two-way audio (experimental)** – With `cameras` on, you can talk through a camera that has a speaker from the Alexa app's mic button. It needs a camera in the iOS 27 form, such as a UniFi Protect doorbell. Talkback is typically available from doorbells, as most other cameras have no speaker, and the audio may lag. Ask Alexa to discover devices after upgrading to pick this up.

- **`deviceCleanup` now also removes unknown devices** – With `deviceCleanup` on, each request from Alexa is checked against the devices discovered from Homebridge. A request for a device Homebridge no longer has is rejected and the device is removed from Alexa, so a stale cached device can't control the wrong thing. A device is only removed once it has been missing from three refreshes in a row, about 30 minutes or more with the default `refresh`, so a bridge that is restarting or slow to answer keeps its devices. A device Homebridge still publishes is no longer removed for not responding.

#### Fixes

- Fixed `combine` for devices on two different Homebridge bridges: Alexa now gets the state of both bridges, not just the first one's.
- Two accessories on the same bridge with the same name, manufacturer and type (for example two lamps both called "Lamp") are now both discovered. Before, the second was dropped. The first keeps its existing Alexa device; the second is new, so ask Alexa to discover devices again to see it.
- A camera's microphone, recording switch, operating mode and data stream services are no longer published to Alexa, even with `cameras` off. Before, the recording switch showed up as a plug named after the camera, and "turn off" would stop recording. A camera's speaker is also dropped with `cameras` off; speakers on other accessories are unchanged.
- Fixed a crash when a device or its Homebridge can't be reached during a relative change, such as "brighten the lamp" or "make the light warmer". Alexa is now told the device isn't responding, and nothing is sent to the device.
- Fixed a crash when a Homebridge instance or child bridge disconnects before its events are registered, for example while it restarts (#842). Fixed in `hap-node-client` 0.2.10.
- Blinds now tell Alexa their real position changes. Before, a blind that closed was reported as open, and a blind stopped part way reported nothing, so routines triggered by a blind opening or closing didn't run correctly. A blind now counts as closed only when fully closed and as open at any other position, the same as when Alexa asks for its state. Nothing needs to be rediscovered.
- Garage doors now report the right state when Alexa asks. Before, a closed door was reported as open, and an open door as closed. Ask Alexa to discover devices after upgrading to pick this up.
- "Make the light cooler" and "make the light warmer" are no longer swapped.
- Color temperatures now stay within the range each light supports. Before, asking for one outside it, such as "warm white" on some lights, could fail. Ask Alexa to discover devices after upgrading to pick this up.
- "Set the light to white" now uses the white LEDs of a color light that has them, and no longer sends a hue, which put some lights back into color mode. Thanks to @pauleec for both light fixes.
- A television input without an identifier no longer stops all devices from being discovered. That input is left out.
- Heater-coolers, such as air conditioners, now use the right modes. Before, auto was shown as off, "off" set auto, "auto" failed, and a unit that was off was shown as heating or cooling. Setting heat, cool or auto now also turns the unit on.
- Thermostats and heater-coolers now only offer Alexa the modes they support, for example no "cool" on a heat-only thermostat. Ask Alexa to discover devices after upgrading to pick up both changes.
- A `deviceList` entry that isn't a valid regular expression, such as `*Lamp`, no longer stops discovery. It's logged and only matches a device with exactly that name. A blank entry now matches nothing; before, it matched every device.
- A `combine` entry without `into` or `from` no longer stops discovery. It's logged and skipped. `from` can also be a single name.
- If `combine.into` names no device, the `from` devices are now kept instead of disappearing from Alexa. Names that match no device are logged as errors instead of only in debug mode.
- Cleanup log messages now name the request and show the decoded device name, and say why the device is being removed.
- On a television whose speaker has both Volume and Volume Selector, "volume up" and "volume down" no longer set the volume to 0, and "turn it up by 10" now changes the volume. Ask Alexa to discover devices after upgrading to pick this up.
- "Rewind" now works on televisions that support it. Before, it was offered to Alexa but always failed. A television that can't rewind no longer offers it. Ask Alexa to discover devices after upgrading to pick this up.

#### Changes

- **Node.js 22.12 or later is now required.**
- New dependencies: `werift` (WebRTC) and `ffmpeg-for-homebridge`.
- Node.js 20 is dropped from the CI test matrix.

## 0.10.0 (2026-10-23)

## [Version 0.10.0](https://github.com/northernman54/homebridge-alexa/compare/0.9.3...0.10.0)

#### New Features

- **Smoke, Carbon Monoxide and Leak sensors as Contact Sensors** (#798, #799) – A new optional setting, `alexaAlertSensors`, sends these sensors to Alexa as Contact Sensors so they can trigger Alexa routines. For example, Alexa can announce which sensor went off. An alert shows as **DETECTED** and a clear sensor as **NOT_DETECTED**. These sensors work only in routines; there are no voice commands for them. Turn on `routines` as well so Alexa gets sensor events as they happen.
- **`instanceDenylist`** (#806) – Leave out whole Homebridge instances by their username (MAC address, e.g. `0E:12:34:56:78:9A`). This works the same way as in homebridge-gsh. You can set it in the plugin settings in the Homebridge UI.

#### Fixes

- Fixed playback controls on Yamaha Home accessories. Names with parentheses or quotes are now handled correctly.
- Motion, Contact, Smoke, Carbon Monoxide and Leak sensors can now always be queried, so Alexa can check their state when routines are enabled.
- `sendDeleteReport` now logs its errors properly, and a log line is written each time a delete report is sent.
- Each batch of pending device delete reports is now limited to 250.

#### Changes

- Updated dependencies, including `@homebridge/hap-client` 5.3, `mqtt` 5.15, ESLint 10 and `axios`.
- Fixed lint issues (#813).

## 0.9.3 (2025-10-18)

## [Version 0.9.3](https://github.com/northernman54/homebridge-alexa/compare/0.9.2...0.9.3)

#### Fixes

- Fix for RangeController response property name for window covering state reporting (#786)

#### Changes

- Dependency Updates

## 0.9.2 (2025-09-13)

## [Version 0.9.2](https://github.com/northernman54/homebridge-alexa/compare/0.9.1...0.9.2)

#### Changes

- Dependency Updates
  
## 0.9.1 (2025-08-13)

## [Version 0.9.1](https://github.com/northernman54/homebridge-alexa/compare/0.9.0...0.9.1)

#### Bug Fix

- AC can't change temperature #579

## 0.9.0 (2025-03-30)

## [Version 0.9.0](https://github.com/northernman54/homebridge-alexa/compare/0.8.2...0.9.0)

#### Changes

- Major improvement in the handling of missing or orphan devices in Alexa.  When `deviceCleanup` is enabled the plugin will inform Alexa when a request is received for a missing or orphan device, and tell Alexa to remove the device.

#### Bug Fix

- Fix for Routines not working #761
- Fix for missing Mute function with Apple TV

#### Changes

- Increased test case coverage

## 0.8.2 (2024-12-27)

## [Version 0.8.2](https://github.com/northernman54/homebridge-alexa/compare/0.8.1...0.8.2)

#### Bug Fix

- Doorbell events not being received
  
## 0.8.1 (2024-12-24)

## [Version 0.8.1](https://github.com/northernman54/homebridge-alexa/compare/0.8.0...0.8.1)

#### Bug Fix

- Improved performance for Playback and Input controller, and resolve device not responding after a command
  
## 0.8.0 (2024-12-24)

## [Version 0.8.0](https://github.com/northernman54/homebridge-alexa/compare/0.7.1...0.8.0)

#### Changes

- Changed behaviour for missing devices, and have updated the plugin inform Alexa about some missing devices so they can be automatically deleted.  Feature is enabled with the config option `deviceCleanup`.  Currently only removes devices when it detects that the homebridge instance / child bridge associated with the device is no longer available.

- Improved performance on `Alexa turn off all the lights`
  
## 0.7.1 (2024-09-24)

## [Version 0.7.1](https://github.com/northernman54/homebridge-alexa/compare/0.7.0...0.7.1)

#### Changes

- Update `filter` to accept a list of addresses and ports ie "192.168.1.11:51551, 192.168.1.11:46047"
- Add config option `enhancedSkip` to allow the wording `Alexa, tv skip` when watching youtube via appletv-enhanced to push the select button on the remote.
- Homebridge 2.0 support

## 0.7.0 (2023-05-30)

## [Version 0.7.0](https://github.com/northernman54/homebridge-alexa/compare/0.6.9...0.7.0)

#### Changes

- Filter discovery of devices from homebridge-alexa-smarthome 
- Updates to package dependencies

## 0.6.9 (2023-03-30)

## [Version 0.6.9](https://github.com/northernman54/homebridge-alexa/compare/0.6.8...0.6.9)

#### Changes

- Enables Thermostat type accessory to `Turn Off` and `Turn On` #605 ( Tks @banboobee ).  To preserve existing functionality the inital / default behaviour for the `Turn on Thermostat` command is to return an error message `That command does not work on device` unless the new optional config setting `Thermostat Turn On Behaviour` is set.
- Minor style updates to Config Menu
- Updates to package dependencies

## 0.6.8 (2023-12-13)

## [Version 0.6.8](https://github.com/northernman54/homebridge-alexa/compare/0.6.7...0.6.8)

#### Changes

- Fix for issue #591, Window coverings / blinds show as unresponsive in the Alexa App

## 0.6.7 (2023-09-27)

## [Version 0.6.7](https://github.com/northernman54/homebridge-alexa/compare/0.6.6...0.6.7)

#### Changes

- Fix for issue #579, AC can't change temperature
  
## 0.6.6 (2023-07-07)

## [Version 0.6.6](https://github.com/northernman54/homebridge-alexa/compare/0.6.5...0.6.6)

#### Changes

- Fix for issue #572, Issue with Heater/Cooler devices and alexa status request failing with an error.

## 0.6.5 (2023-01-03)

## [Version 0.6.4](https://github.com/northernman54/homebridge-alexa/compare/0.6.4...0.6.5)

#### Changes

- Fix for issue #551, which includes an alternate device naming approach that combines the HomeKit internal services names for an accessory to resolve some issues with duplicate device names.  The new config option `mergeServiceName` enables this feature.  This option if enabled is a break changing for existing implementations, and will cause existing devices to no longer be controllable by Alexa.  You will need to remove the non-functioning devices from the Alexa App and ask Alexa to discover devices again to resolve.

## 0.6.4 (2023-01-03)

## [Version 0.6.4](https://github.com/northernman54/homebridge-alexa/compare/0.6.3...0.6.4)

#### Changes

- Fix for issue #564

## 0.6.3 (2023-01-03)

## [Version 0.6.3](https://github.com/northernman54/homebridge-alexa/compare/0.6.0...0.6.3)

#### Changes

- Disable support for ipv6, this was problematic for some users #561

## 0.6.0 (2023-01-03)

## [Version 0.6.0](https://github.com/northernman54/homebridge-alexa/compare/0.5.63...v0.6.0)

#### Changes

- Added additional debug logging to easily determine child bridge address to aid Homebridge Accessory Dumps
- Updates to hap-node-client to better support usage of ipv6 and removal of request dependancy
- Update to gh-md-toc ( generates TOC for README )
- Merge current beta functionality into main code base
- Enable ability to change cloud transport `CloudTransport`, to provide improved connectivity in some setups. Previously these had been available in the beta.
- Removed the Alexa contact sensor ( which shows the status of the connection to the cloud servers ) from the list of devices passed to Alexa.
- Updated and simplified the Homebridge-UI plugin settings menu for homebridge-alexa

## 0.5.63 (2022-04-27)

## [Version 0.5.63](https://github.com/northernman54/homebridge-alexa/compare/v0.5.61...v0.5.63)

#### Changes

- Updates to README in regards to switch to subscription based model for the cloud services.
- Lower default cloud connection keepalive to 5 minutes

## 0.5.61 (2022-03-21)

## [Version 0.5.61](https://github.com/northernman54/homebridge-alexa/compare/v0.5.56...v0.5.61)

#### Changes

- Updates to README in regards to switch to subscription based model for the cloud services.
- Further fixes for #507/#508

## 0.5.56 (2022-03-21)

## [Version 0.5.56](https://github.com/northernman54/homebridge-alexa/compare/v0.5.54...v0.5.56)

#### Changes

- Fix for #507

## 0.5.54 (2022-01-03)

## [Version 0.5.54](https://github.com/northernman54/homebridge-alexa/compare/v0.5.52...v0.5.54)

#### Changes

- Merge current beta into master
- Expose cloud connection keep alive tuning parameter #479
- Extend filtering to routines event registration - Resolve #458 #459 #461 #465
- Reduce amount of logging

## 0.5.37 (2021-06-15)

## [Version 0.5.37](https://github.com/northernman54/homebridge-alexa/compare/v0.5.33...v0.5.37)

#### Changes

- Update event/routine logic to stop sending events for connectivity error #441.  This should reduce the frequency of doorbell events triggered by homebridge restarts.

## 0.5.33 (2021-03-17)

## [Version 0.5.33](https://github.com/northernman54/homebridge-alexa/compare/v0.5.25...v0.5.33)

#### Changes

- Changed blinds, and doors etc to leverage minValue and maxValue from Issue #434
- Updated FANS from SWITCH to FAN display category issue #172

## 0.5.25 (2020-12-28)

## [Version 0.5.25](https://github.com/northernman54/homebridge-alexa/compare/v0.5.21...v0.5.25)

#### Changes

- Prioritize doorbell notification events ( found that they were being queued behind motion alerts when someone walked up to the door and delayed by almost a minute. )
- Fix for Apple TV Remote plugin crashing the Alexa Plugin

## 0.5.21 (2020-12-28)

## [Version 0.5.21](https://github.com/northernman54/homebridge-alexa/compare/v0.5.20...v0.5.21)

#### Changes

- Removed logging of alexaDiscovery response due to issue #402
- MQTT Connection recovery tuning for issue #401

## 0.5.20 (2020-12-27)

## [Version 0.5.20](https://github.com/northernman54/homebridge-alexa/compare/v0.5.17...v0.5.20)

#### Changes

- Updated development work flow to support nodemon.
- Updated description in package.json to better describe this plugin.  Used by plugin search on homebridge.io
- Moved device filtering to before duplicate name check
- When DEBUG is enabled plugin will log the parsed Alexa discovery response ( alexaDiscovery.json ) into current directory.

## 0.5.17 (2020-11-18)

## [Version 0.5.17](https://github.com/northernman54/homebridge-alexa/compare/v0.5.16...v0.5.17)

#### Changes

- Improvements for homebridge-apple-tv-remote behaviour, and removal of the need to create a Pause button in the config

## 0.5.16 (2020-10-18)

## [Version 0.5.16](https://github.com/northernman54/homebridge-alexa/compare/v0.5.14...v0.5.16)

#### Changes

- Fix for issue #374 - Events being sent twice

## 0.5.14 (2020-10-18)

## [Version 0.5.14](https://github.com/northernman54/homebridge-alexa/compare/v0.5.12...v0.5.14)

#### Changes

- Adds filtering ( ignorelist ) of devices from discovery, tks @pwilms

## 0.5.12 (2020-10-07)

## [Version 0.5.12](https://github.com/northernman54/homebridge-alexa/compare/v0.5.11...v0.5.12)

#### Changes

- Fix the Alexa discovery failing for large cookie objects, Alexa spec says max 5k.

## 0.5.11 (2020-09-16)

## [Version 0.5.11](https://github.com/northernman54/homebridge-alexa/compare/v0.4.74...v0.5.11)

#### Changes

- Inputs - Allows creating TV or Entertainment unit input controls
- Channels - Allows changing TV channels
- Blinds / Window Coverings - Support for natural language to control
- Garage Doors Support for natural language to control
- Numerous issue fixes

## 0.4.74 (2020-09-16)

#### Changes

No change log
