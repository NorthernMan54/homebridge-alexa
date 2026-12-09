# Duplex Inbound Sync (Alexa -> HomeKit) — Maintainer Notes

## Overview
`AlexaInboundManager` (`src/lib/alexaInbound.js`) adds optional, zero-configuration inbound synchronization of **Alexa-only** Smart Home devices (third-party Wi-Fi AC/Thermostats, multi-speed Ceiling Fans, Air Purifiers, RGB/CCT Lights, Switches, and Outlets) directly into Apple HomeKit alongside `homebridge-alexa`'s existing outbound Homebridge -> Alexa skill relay.

- **100% Opt-In & Non-Breaking:** Disabled by default (`"inbound": false`). When `false`, `homebridge-alexa` runs identically to `v0.10.0`.
- **Untouched `homebridge.ca` Cloud Relay:** `src/lib/alexaLocal.js` and all `mqtts://alexa.homebridge.ca` authentication/subscription flows remain completely untouched.

---

## How Echo Loops Are Prevented Automatically (Zero Manual Allowlists)
Running separate outbound and inbound plugins normally causes infinite discovery loops (`Homebridge -> Alexa -> Homebridge`). Solving both directions inside `homebridge-alexa` eliminates loops automatically:

1. **Outbound -> Inbound Block:**
   - During `alexaDiscovery`, `src/lib/alexaActions.js` records every exported `endpointId` into `platform.exportedEndpointIds`.
   - `_shouldImportEndpoint()` automatically skips any Alexa endpoint matching `exportedEndpointIds`, Homebridge manufacturer/description signatures, Amazon virtual room groups (`virtual@...`), vendor synthetic rooms, and `ALEXA_VOICE_ENABLED` Echo/AVS endpoints.
2. **Inbound -> Outbound Block:**
   - Imported HomeKit accessories are stamped with `Manufacturer: "homebridge-alexa-inbound"` and `SerialNumber: "ALX-IN-<entityId>"`.
   - `Accessory.prototype.toAlexa` (`src/lib/parse/Accessory.js`) skips `homebridge-alexa-inbound` / `ALX-IN-*` accessories so they are never re-exported back to Alexa.

---

## Amazon `/nexus/v1/graphql` Engine
Amazon has deprecated legacy `/api/phoenix/state` REST polling/control in several regions (including AU/UK/EU, where `/api/phoenix/state` silently times out). `AlexaInboundManager` uses Amazon's current `/nexus/v1/graphql` endpoint for:
- Single-request inventory + live feature state snapshots (`DuplexSmartHomeSync` query)
- Real-time device control (`setEndpointFeatures` mutation across `power`, `brightness`, `color`, `colorTemperature`, `thermostat`, `range`, and `toggle`)

### Supported HomeKit Mappings
| Alexa Category / Capability | HomeKit Service | Mapped Characteristics |
| :--- | :--- | :--- |
| `THERMOSTAT` / `Alexa.ThermostatController` | `Service.Thermostat` | `CurrentTemperature`, `TargetTemperature`, `CurrentHeatingCoolingState`, `TargetHeatingCoolingState` (`OFF`/`HEAT`/`COOL`/`AUTO`) |
| `FAN` / `AIR_PURIFIER` / `Alexa.RangeController` | `Service.Fanv2` | `Active`, `RotationSpeed` (auto-snapped discrete `minStep` detents for <=12-speed fans), `SwingMode` (`Oscillation`), `TargetFanState` (`AutoMode`) |
| `LIGHT` / `Brightness` / `Color` / `ColorTemperature` | `Service.Lightbulb` | `On`, `Brightness`, `ColorTemperature` (Kelvin <-> Mired clamped `[153..454]`), `Hue`, `Saturation` |
| `SWITCH` | `Service.Switch` | `On` |
| `SMARTPLUG` / other `PowerController` | `Service.Outlet` | `On`, `OutletInUse` |

---

## Authentication Modes (`homebridge.ca` Cloud Hook + Local Fallback)

### 1. Cloud-Managed Auth Hook for `homebridge.ca` (`Alexa.DuplexAuth`)
Because `alexaLocal.js` already routes incoming MQTT directives on `command/<username>/#` to `this.eventBus` by `directive.header.namespace`, `src/plugin.js` registers an `Alexa.DuplexAuth` listener:

```json
{
  "directive": {
    "header": {
      "namespace": "Alexa.DuplexAuth",
      "name": "SetAuthBundle",
      "payloadVersion": "3",
      "messageId": "uuid"
    },
    "payload": {
      "authBundle": {
        "refreshToken": "Atnr|...",
        "localCookie": "...",
        "amazonPage": "amazon.com"
      }
    }
  }
}
```

This allows `homebridge.ca` to optionally deliver and rotate Amazon session bundles over the existing authenticated MQTT connection as a managed subscriber feature without users ever opening a local proxy port.

### 2. Local `alexa-cookie2` Fallback (For Immediate Local Testing)
If no auth bundle exists yet at `<storagePath>/persist/alexa-inbound-auth.json`, `AlexaInboundManager` starts a one-time `alexa-cookie2` login proxy on `http://<lan-ip>:7280/`, persists the resulting `refreshToken` into `<storagePath>/persist/alexa-inbound-auth.json`, and auto-refreshes it every 4 days.

### Quick Local Test Config
```json
{
  "platform": "Alexa",
  "name": "Alexa",
  "username": "<homebridge.ca-user>",
  "password": "<homebridge.ca-pass>",
  "inbound": true,
  "amazonDomain": "amazon.com",
  "acceptLanguage": "en-US"
}
```
