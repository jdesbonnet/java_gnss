# NTRIP & RTCM

GNSS Java also includes components for NTRIP workflows and RTCM parsing.

## NTRIP

- Client functionality for connecting to casters and consuming correction data.
- Caster-side support components for station and rover interactions.

## RTCM

- Parser support for RTCM v3 message handling.
- Integration points to process correction streams in real time.

## Operational notes

- Keep connection credentials and endpoints in environment-specific config.
- Monitor stream quality and reconnect behavior for long-running sessions.
- Use logging around connection lifecycle and message parsing.

For API-level usage and class details, see JavaDoc.

## Station status API

Alongside the NTRIP port (2101) the caster runs a small HTTP API (port 5005).

### `POST /status`

A base station reports its state as JSON:

```json
{
  "stationId": "galway_east",
  "timestamp": 1766657000000,
  "battery": 90,
  "temperature": 20,
  "nmeaSentences": "$GNGGA,...*5B\r\n$GNGSA,...*3A\r\n$GPGSV,...*65",
  "gsvSentences": "$GPGSV,...*65\r\n$GAGSV,...*77"
}
```

- `stationId` is the mountpoint the station is connected on.
- `nmeaSentences` carries any NMEA sentences (GGA, RMC, GSA, GSV, GST, VTG),
  separated by CR LF. `gsvSentences` is the older GSV-only field; either or
  both may be sent.

Responses: `204` accepted, `400` body is not valid JSON or has no `stationId`,
`404` no station is connected on that mountpoint, `405` not a POST.

### `GET /stations`

Returns every station with its `mountpoint`, whether it is `running`, and its
`statusUpdates`, oldest first. The caster keeps the most recent 600 updates
per station.

## Live dashboard

`chart/dashboard.html` charts NMEA data in real time: sky plot, signal
strength, satellite counts, position scatter, DOP, fix quality, error
estimates, speed and course. It needs no build step; serve the repository
over HTTP and open the page:

```bash
python3 -m http.server 8000
# http://localhost:8000/chart/dashboard.html
```

Inputs: the caster's `/stations` endpoint, replay of an NMEA log file, a
receiver on a serial port (Web Serial, Chrome or Edge), or a WebSocket or
Server-Sent Events stream of NMEA lines. A source can be preset in the URL:

```
dashboard.html?source=caster&url=http://localhost:5005/stations&mountpoint=galway_east&autostart=1
dashboard.html?source=stream&url=ws://localhost:8080/nmea&autostart=1
```

The caster source shows only what stations post: charts that need GGA, GSA or
GST stay empty until those sentences are included in `nmeaSentences`.

Parser and data-store tests: `node --test chart/test/nmea.test.mjs`.
`chart/sample.nmea` is simulated data, regenerated with
`node chart/test/make-sample.mjs chart/sample.nmea`.
