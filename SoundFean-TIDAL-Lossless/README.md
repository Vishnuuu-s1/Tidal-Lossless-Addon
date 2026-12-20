# SoundFean TIDAL · Lossless player

This package contains the SoundFean search and stream API and a web player using the official TIDAL SDK. It requests Hi-Res FLAC by default and accepts standard FLAC. It stops when the SDK reports a preview, a lossy format or an unconfirmed stream.

**Check playback access first.** TIDAL's standard developer platform documents preview playback. Full tracks require a TIDAL application approved for full playback, an eligible signed-in account and a supported browser. A subscription alone may still produce a preview. Search and “Open in TIDAL” remain available when the app has catalogue access.

Clients that only accept direct audio URLs cannot play these results through their generic audio element. The stream route checks availability and returns an SDK media product and a web player link. Playback stays in the TIDAL SDK. There are no permanent downloads.

## Deploy the ZIP

1. Extract the ZIP and use the directory with `package.json` as the project root. Choose a Node 22 or 24 web service. Run `npm ci` to install, then `npm start` to build the browser files and listen on the host's port. The default port is 3000.
2. Register the exact public HTTPS callback `https://YOUR-HOST/player.html` for your application in the [TIDAL developer dashboard](https://developer.tidal.com/). Browser sign-in uses authorization code with PKCE and requests `playback` and `r_usr`.
3. Configure the three settings below in the host's private environment settings. Restart or rebuild when changing them. The client ID is public. Never publish the client secret, access key or account tokens.
4. Check `/health` and then visit `/player.html`. Sign in to TIDAL, enter the separate add-on key in the search form and select a track. Only sign in on the official TIDAL login page. A catalogue badge describes the release. The player displays the quality reported during playback.

| Setting | Value |
| --- | --- |
| `TIDAL_CLIENT_ID` | Client ID of your registered TIDAL application. Required for the web player. |
| `TIDAL_CLIENT_SECRET` | Matching server-side secret for catalogue requests via client credentials. |
| `TIDAL_ACCESS_KEY` | A separate random key you create to restrict the add-on routes. Generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. |

You can optionally set `TIDAL_COUNTRY_CODE` to your account's two-letter country code. The default leaves the region to TIDAL.

For a server with an authorized user grant, you can set `TIDAL_ACCESS_TOKEN` and/or `TIDAL_REFRESH_TOKEN` instead of the client secret. User tokens take priority. A refresh grant can renew an expired token. Renewed credentials are held in memory, so an instance restart may require an updated refresh token if it rotated. Server tokens never go to the browser. Browser playback uses its own TIDAL user sign-in.

The included Dockerfile runs the same Node service. Supply settings at runtime. For standalone Vercel deployment, use the included `vercel.json` with `npm run build`. The public client ID must be available at build time. When installing under `SoundFean-main/tidal-addon` in a larger project, keep the parent routing rules and serve the player assets at the root of the add-on host.

## Add-on endpoints

Set the `X-Addon-Key` request header to your private add-on key. Apps that require a manifest URL may instead use `https://YOUR-HOST/a/YOUR-ADDON-KEY/manifest.json`. Keep keyed links private because hosts may log request paths. Keyed search and stream paths use the same prefix. The `/tidal` prefix is optional.

| GET route | Response |
| --- | --- |
| `/health` | Public status and configuration flags. These check for settings only. |
| `/a/manifest.json` | SoundFean identifier and supported quality choices. |
| `/a/search?q=hello&limit=5` | Ordered tracks with artist, album, duration and available TIDAL catalogue tags. Also accepts `query`. |
| `/a/stream/123?quality=HI_RES_LOSSLESS` | Checks whether TIDAL grants a full FLAC manifest to the server session. Select `LOSSLESS` to request standard FLAC only. |
| `/player.html?track=123` | Opens the web player for that ID. Select Play after signing in. |

To integrate another client, open the returned `playerUrl` relative to the add-on origin, or use the returned `mediaProduct` with the official SDK. The browser player also works independently of the server's manifest check. An app-only server token can have different permissions from a signed-in user. Never treat the server result as proof that the device played lossless audio.

## Diagnostics

- `401 ADDON_KEY` means the private add-on key did not match. Other 401 responses indicate a TIDAL authorization failure.
- `403 FULL_REQUIRES_HIGHER_ACCESS_TIER` indicates preview-only app access. Open the track in TIDAL or contact TIDAL about application access.
- `406 NO_FLAC` means TIDAL offered no matching lossless format.
- `429` means to wait before trying again. `502` and `504` indicate an invalid upstream response or a timeout. `503` indicates incomplete configuration.

Run `npm test` for the offline automated tests. These simulate TIDAL responses. To verify real playback, check a known track in the browser after signing in. The TIDAL SDK handles necessary playback events. Optional performance and targeting categories are disabled.

## References

- [TIDAL platform and playback availability](https://developer.tidal.com/documentation/api-sdk/api-sdk-overview)
- [TIDAL API reference](https://tidal-music.github.io/tidal-api-reference/)
- [Official TIDAL web SDK](https://github.com/tidal-music/tidal-sdk-web)
