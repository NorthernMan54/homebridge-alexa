# Cameras: design, skill changes, live test and Amazon requirements

Status: experimental, behind the `cameras` option. Plugin side complete and tested locally; the live skill needs no changes; device testing outstanding.

## How it works

```
Alexa ──InitiateSessionWithOffer──▶ Skill (Lambda) ──MQTT command──▶ homebridge-alexa
                                                                       │ HapCameraStream: Setup Endpoints,
                                                                       │ Selected RTP Stream Configuration (HAP, insecure mode)
                                                                       ▼
                          Camera plugin ──SRTP H.264 (+ Opus / AAC-ELD)──▶ WebRTCBridge (werift)
Alexa ◀──AnswerGeneratedForSession── Skill ◀──MQTT response── answer SDP │
Echo Show ◀═════════════════ WebRTC (DTLS-SRTP, ICE via STUN/TURN) ═════╛
```

| Piece | File | Role |
|---|---|---|
| Discovery | `src/lib/parse/Service.js`, `Accessory.js` | First Camera RTP Stream Management service → endpoint with `Alexa.RTCSessionController` and `Alexa.EndpointHealth`, category `CAMERA`. Doorbell + camera → one `CAMERA`/`DOORBELL` endpoint keeping the doorbell's endpointId. `Camera` cookie holds the HAP iids. |
| Directives | `src/lib/alexaActions.js` `alexaRTCSessionController` | Maps the three directives to `CameraSessions`, answers with the matching event or an `ErrorResponse`. |
| Sessions | `src/lib/camera/sessions.js` | Answer within 5 s, max 4 at once, clean up on every exit. A session counts as connected when its WebRTC connection connects (Alexa doesn't send `SessionConnected`); one that never connects ends after 30 s, one whose WebRTC connection fails or closes ends at once, and one that stays disconnected (an Echo Show that lost its network) ends after 15 s, and one whose camera stops sending video ends after 10 s. |
| HAP control | `HapCameraStream`, from `@homebridge/camera-utils` | One persistent HTTP connection per stream (HAP-NodeJS 2.4 needs it). Reads `Active` (insecure mode can't write it), reads audio codecs, starts and stops. |
| Media | `WebRTCBridge`, from `@homebridge/camera-utils`, set up for Alexa in `src/lib/camera/cameraUtils.js` (ICE servers and interface, H.264 level 4.1 cap, an Echo that can't decode) | Decrypts camera SRTP, writes H.264 untouched to the WebRTC track, sends RTCP receiver reports to the camera. |
| Audio | `@homebridge/camera-utils` | Opus passed through; AAC-ELD (always 16 kHz) converted to Opus with ffmpeg-for-homebridge; otherwise video only. |

### iOS 27 cameras

HAP-NodeJS 2.4 lets a plugin publish a camera in the iOS 27 form (UniFi Protect does for its HEVC cameras): a Camera Multi-Tier RTP Stream Management service (`00008031`) instead of RTP Stream Management. The plugin supports both forms; the Camera cookie's `form: "tiers"` picks `TierCameraStream` (`src/lib/camera/tierStream.js`) over `HapCameraStream`.

| | Classic form | iOS 27 form |
|---|---|---|
| Setup | Setup Endpoints | Setup Endpoints (same TLV) |
| Start / end | Selected RTP Stream Configuration | RTP Streaming Control: tier id + our SSRCs, status in the write response |
| Video | H.264, passed through; converted down when its SPS is above level 4.1 (UniFi Protect may serve 2560x1440 whatever is asked) | HEVC, converted to H.264 by ffmpeg (`HevcToH264`), the bridge feeding it decrypted RTP |
| Audio | Opus passed through, or AAC-ELD converted | Opus, passed through |
| SRTP | camera sends under our key | camera sends under its own key; our RTCP under ours |
| Keyframes | no way to ask | RTCP PLI, sent at start and for Alexa's PLIs |
| Liveness | RTCP every second | same; the camera ends a stream after 25 s without RTCP |

**Requires a HAP-NodeJS change.** 2.4 serves this service, and holds Setup Endpoints answers, only for pair-verified connections, so no insecure-mode client can stream. The proposed upstream change marks a connection that passed the insecure-mode PIN check and accepts it in `ConnectionSessions.serves()` and `Characteristic.answerTransientWrite()`; `tools/camera-modern/patch-insecure.js` applies the same change to a local 2.4.0-beta.2 test camera.

Converting HEVC costs CPU per live view. The first conversion probes for the platform's hardware H.264 encoder and uses it, falling back to libx264 if it's missing or later fails before producing a frame (`videoEncoderCandidates()`):

| Platform | Encoder tried first | Notes |
|---|---|---|
| macOS | `h264_videotoolbox`, with `-hwaccel videotoolbox` decoding | verified |
| Linux x64 | `h264_qsv` (Intel graphics) | untested |
| Linux ARM | `h264_v4l2m2m` (Raspberry Pi 4) | untested; the Pi 5 has no H.264 encoder |
| Windows | none | Homebridge's ffmpeg has no hardware encoders there |

On ARM converting in software (a Pi 5, or a Pi 4 whose encoder fails), the bridge asks the camera for its tier nearest 640×360 at up to 600 kbps instead of 1280×720.

Not supported: two-way audio, PTZ (`RangeController`), snapshots, recordings, WebRTC stream management (the iOS 27 from-away path: SFrame-encrypted, camera-made offers).

## Skill side: no changes needed

Checked against `alexaAwsBackend`:

* **Lambda** (`awsLambda/index.js`) forwards every payload-version-3 directive with an endpoint, whatever its namespace, so `Alexa.RTCSessionController` reaches the API server. It puts the original `messageId` back on the response, so the plugin's fresh `messageId` on events doesn't matter.
* **API server** (`awsWebsite/app/api.js`) publishes the directive to `command/<user>/1` and returns whatever arrives on `response/<user>/1` with the same **`correlationToken`**, which the plugin copies. Its broker timeout is 6 s; the plugin answers within 5 s.
* **Discovery** passes through unfiltered, so the `RTCSessionController` capability and `CAMERA` category reach Alexa.

What the plugin sends back, for reference:

| Directive | Plugin response `event.header` | `event.payload` |
|---|---|---|
| `InitiateSessionWithOffer` | `Alexa.RTCSessionController` / `AnswerGeneratedForSession` | `{ "answer": { "format": "SDP", "value": "v=0..." } }` |
| `SessionConnected` | `Alexa.RTCSessionController` / `SessionConnected` | `{ "sessionId": "..." }` |
| `SessionDisconnected` | `Alexa.RTCSessionController` / `SessionDisconnected` | `{ "sessionId": "..." }` |
| any failure | `Alexa` / `ErrorResponse` | `{ "type": "ENDPOINT_UNREACHABLE" \| "ENDPOINT_BUSY" \| "INVALID_DIRECTIVE" \| "INVALID_VALUE" \| "INTERNAL_ERROR", "message": "..." }` |

Watch for: the API server's per-user throttle (10 commands at once) and its 6 s broker timeout, which a slow camera plugin could hit before the plugin's own 5 s limit if MQTT is slow.

## Live test results

First live run (Echo Show, live skill, plugin from `beta-0.11.0`, UniFi Protect cameras): Porch and Side Door showed live, answers in 308–407 ms, WebRTC connected about 1 s later, AAC-ELD audio converted to Opus, no dropped packets.

Learned:

* **Alexa doesn't send `SessionConnected`**; only `InitiateSessionWithOffer` and `SessionDisconnected`. Sessions now track the WebRTC connection instead.
* **HAP-NodeJS 2.4 beta breaks every insecure-mode camera client.** Setup Endpoints is now a transient characteristic whose answer is held only for authenticated (paired) connections (`answerTransientWrite` in `Characteristic.ts`), so an insecure client always reads the default error (status 2). Cameras work on HAP-NodeJS 2.3.x. Needs an upstream fix before 2.4 ships.

## Live test runbook (test account)

1. Homebridge (Node.js 22+, insecure mode) with an H.264 camera plugin — homebridge-camera-ffmpeg, homebridge-unifi-protect — plus a doorbell camera if available.
2. Plugin from the `beta-0.11.0` branch, `"cameras": true`, started with `DEBUG=alexa:camera:*`.
3. "Alexa, discover devices". Check in the Alexa app: each camera listed once as a camera; the doorbell camera as one video doorbell; existing doorbell routines still fire.
4. On an Echo Show: "Alexa, show the <camera>". Expect in the log `answer ready ... ms`, `connection ... connected`, then on close a packet count with `dropped: 0`.
5. Repeat for: Fire TV; a camera with AAC-ELD audio (log shows `transcoder starting`); a doorbell press popping up the live view; two Echo Shows at once; a 5-minute view; Homebridge behind a strict NAT or mobile hotspot (may need `cameraIceServers` TURN).
6. Record: time to picture, audio present, any `ErrorResponse` type.

Likely first failures: Alexa's offered H.264 profile not matching ours (`profile-level-id=42e01f`, packetization-mode 1) — visible as a failed answer or no video; the API server's 6 s broker timeout; NAT without TURN.

Local stand-in for all of this: `tools/camera-spike` (`node camera.js`, then `node alexa-sim.js`, `STUN=1` for public STUN, `AAC_ONLY=1` on the camera for AAC-ELD, `EXIT_AFTER=3` on the camera to play its Homebridge shutting down mid-stream, `FORCE_SIZE=2560x1440` on the camera to play a 1440p level 5.1 stream). `src/lib/camera/hostShutdown.test.js` runs both shutdown cases in CI: the camera's Homebridge stopping mid-view, and homebridge-alexa restarting mid-view. For the iOS 27 form: `cd tools/camera-modern && npm install && node camera.mjs`, then `node ../camera-spike/alexa-sim.js 127.0.0.1:51910`.

## Amazon camera requirements

The skill is already certified; cameras are new endpoints and interfaces it reports at discovery. This checks the plugin against what Amazon's `Alexa.RTCSessionController` and camera documentation asks of a camera endpoint.

| Requirement | Status |
|---|---|
| Display category `CAMERA`; `CAMERA` + `DOORBELL` for video doorbells | Done |
| `RTCSessionController` v3 with `isFullDuplexAudioSupported` | Done (`false`) |
| SDP answer within 6 s | Done (≤ 5 s budget; 25–150 ms measured locally) |
| No trickle ICE: all candidates in the answer | Done |
| IPv4 candidates only | Done |
| Candidates on the default-route interface only | Done: ICE binds to the interface toward the internet, so a Docker bridge, VPN or other virtual interface offers no candidate (a Docker bridge on a host-networked container gained a server-reflexive one through Docker's NAT) |
| Keyframes survive a same-host camera's burst | Done: the camera socket asks for the largest receive buffer the kernel allows (twice `net.core.rmem_max` on Linux, about 416 KB stock), warns once when that's under 1 MB, and a view Alexa can't decode for 10 s (nonstop PLIs on passed-through video) ends with the cause: sequence gaps on arrival and the host's `RcvbufErrors`. Found on a Docker host running UniFi Protect: each 170-packet keyframe overflowed the stock 212,992-byte buffer over loopback |
| NAT traversal (srflx / relay) | Done: public STUN default, configurable STUN/TURN |
| H.264 up to High 4.1, 480p–1080p | Done: camera H.264 passed through, 1280×720 @ 30 requested |
| Audio Opus (or PCMU/PCMA) | Done: Opus passthrough or AAC-ELD → Opus; otherwise audio inactive |
| BUNDLE, rtcp-mux, NACK, PLI, FIR, REMB | Negotiated by werift. **Gap:** PLI/FIR are logged, not turned into a keyframe — HAP has no keyframe request, so the first picture waits for the camera's next keyframe |
| Stream at least 1 minute | No session time limit; untested on a device |
| `SessionConnected` / `SessionDisconnected` answered | Done |
| Error responses | Done: `ENDPOINT_UNREACHABLE`, `ENDPOINT_BUSY`, `INVALID_DIRECTIVE`, `INVALID_VALUE`, `INTERNAL_ERROR` |
| `Alexa.EndpointHealth` (recommended) | Done: `connectivity` on ReportState, `OK` while the camera's streaming is on, `UNREACHABLE` when off or unreadable; not proactively reported |
| Full-duplex audio needs AEC / noise suppression | N/A: one-way audio |
| Device testing on Echo Show / Fire TV | **Outstanding** |
