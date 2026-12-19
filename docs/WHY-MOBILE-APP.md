# Why the M14U mobile app avoids web cold starts and relay errors

If you hit a slow load, cold-start delay, or playback error on the M14U website, you will usually avoid that problem on the **M14U Android app** during normal playback. Here is why.

## Why the website can be slower or fail on some tracks

Browsers enforce strict cross-origin (`CORS`) and media-signature restrictions. Because of those browser rules, the website cannot extract and stream YouTube Music tracks directly inside your browser tab.

Instead, the M14U website relies on external web catalog and relay backends:

1. **Primary + fallback web servers:** On the web, JioSaavn metadata requests hit Vercel first and fail over to the Cloudflare Worker (`/api/jiosaavn/*`), while **audio** resolution hits Vercel first (`302`) and tries the Cloudflare Worker redirect if primary playback fails or times out. Render relays audio if both redirects fail.
2. **Server cold starts:** When the Render fallback server has been idle, waking it up ("cold start") can take 30–60 seconds before audio begins streaming.
3. **Track extraction limits:** Some tracks take longer to resolve or hit upstream CDN issues that browser `<audio>` elements cannot bypass.

## Why the M14U Android app avoids these web relay issues

The [M14U Android app](https://github.com/devsanthoshmk/m14u-workers-v4/releases/latest) resolves and plays YouTube Music directly on your device:

- **Direct YouTube Music extraction on your device:** The app resolves YouTube Music on your phone using Android's `JavaScriptSandbox` where available. Devices without sandbox support resolve tracks in the foreground and can continue playing sources already loaded into Media3. See [older Android support](CAPACITOR.md#newpipe-removal-and-older-android).
- **Native ExoPlayer (`Media3`) streaming:** Audio streams directly from the media CDN through Android's native `Media3` background service without browser `CORS` restrictions or background-tab throttling.
- **Guarded JioSaavn fallback:** If YouTube temporarily fails on a track, the app can fall back to a confident JioSaavn match when fallback is enabled (which still uses the Vercel primary / Render fallback audio path if triggered).

## Get the Android app

Download the [latest APK](https://github.com/devsanthoshmk/m14u-workers-v4/releases/latest/download/m14u.apk) or [add M14U to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/devsanthoshmk/m14u-workers-v4). Find both links and the installed version in **Settings → Android App Updates**.
