# Earth Twin: quality and performance plan

Tested on the live site (https://earth-twin.vercel.app, deploy of `main` at e2aac2b) on 16 Dec 2026, in the Claude
desktop app's browser pane (Chromium, RTX 3060). Numbers are from that one machine: treat them as relative, and
re-measure after each phase with the same views (listed at the end).

## What was measured

| View | Frames | Stalls | Memory (JS heap) | Requests |
|---|---|---|---|---|
| Landing page (before "Go to map") | n/a | n/a | 107 MB | 77 at load |
| Globe, idle | 60 fps, 16.7 ms steady | none | 54 MB | none |
| Manhattan close-up, idle | 60 fps | none | 135-146 MB | 341 in the first 16 s |
| Manhattan, zooming in and out | 51 fps | 2 freezes of ~0.4 s | 152 MB | |
| Land button (Manhattan) | 47 fps during the flight | 4 stalls, worst 0.54 s | peak 208 MB | 264 in 7 s |
| Fly to the Moon | 50 fps | 1 freeze of 0.97 s | 218 MB | 183 |
| Fly to the Sun | 59 fps | 1 stall of 0.21 s | 208 MB | |
| Congo forest, first 24 s after load | | stalls of 0.26 / 0.41 / 0.15 s | 102 MB | 230 |

Server: the HTML answers in ~0.27 s from a terminal (the 7.5 s seen once in the browser pane was the pane, not
Vercel).

## Findings

### A. Loading and first impression
1. **The loading screen hides on the first drawn frame, not when the globe is ready.** `src/app/boot.js:156`
   (`map.once('render', () => hideLoader())`, plus a 4 s fallback at line 157). Measured: hidden at 1.6 s with 21
   map tiles in; tiles kept arriving to 5 s (121) and beyond (192 at 15 s).
2. **"Go to map" is a cross-fade of the landing page over the live globe.** For a moment the "Twin Earth" heading and
   the button float as a ghost over Africa. The map then opens very close (Africa filling the screen) instead of on
   the whole globe.
3. **The landing page already runs the whole 3D app behind it** (107 MB, Cesium, the skybox, the Moon's 2k image,
   the Sun's 864 KB image, clouds, aurora data). Nice backdrop, but it is the slowest possible landing page.
4. **No caching of static files.** Every file, including fingerprinted ones in `/assets/` and `/cesium/`, is served
   with `Cache-Control: public, max-age=0, must-revalidate`, so the browser re-checks all of them on every visit:
   `Cesium.js` (1.7 MB compressed, 5.7 MB parsed), the skybox (6 webp, ~2.8 MB), the Moon (4.6 MB at 8k), the Sun.
5. **The UI library loads from a CDN at runtime**: 36 requests to `cdn.jsdelivr.net` (Shoelace components and Bootstrap
   icons, `src/main.ts:15-21`). One more server that can be slow or down, and a waterfall of small requests.
6. **The weather service is asked on every page load** (`api.open-meteo.com`); it already answered 429 (too many
   requests) during testing.

### B. Smoothness
1. **Freezes during flights**: 0.97 s flying to the Moon (most likely decoding/uploading the 4.6 MB 8k Moon image in
   one go on the main thread), 0.54 s during Land, 0.4 s while zooming among buildings. Long tasks, all on the main
   thread.
2. **Memory climbs to ~210 MB** after a Manhattan landing and a Moon trip and does not come back much.
3. **The FPS chip says "1 FPS" in red when idle** (the app draws on demand when nothing moves). Correct, but to a
   visitor it reads as broken.

### C. Look and feel ("looks cheap")
1. **Brand**: the panel uses an emoji (🌍) as its logo and is titled "Earth Twin", while the landing page and the tab
   say "Twin Earth" (`src/app/shell.ts:180-181`). Favicon is a single PNG: no SVG icon, no Apple touch icon, no web
   manifest, no theme colour.
2. **Top toolbar**: eleven outline icons of equal weight with no labels or grouping beyond thin dividers; the FPS chip
   sits in it as if it were a control. At narrow widths (622 px) the bar grows near the Moon (one more button) and
   **slides over the panel button** (layout bug).
3. **Control panel**: labels touch the left edge (no padding), default bright-cyan "Go"/"Find" buttons that clash with
   the dark theme, coordinates in tiny cyan monospace, a zoom box showing "-2.30" (meaningless to a person), a "Ready"
   status line at the bottom.
4. **Clouds close up look like vertical brush strokes** (Sahara and Mediterranean at ~2,000 km and below): the
   half-resolution volumetric pass smears. The most visible quality problem in screenshots.
5. **Cities at night are dark brown boxes**: no lit windows or street light, so night views look dead.
6. **Zoom buttons jump far**: six clicks go from close over the Sahara to the Earth as a dot.
7. **Height label** showed "2,500 km above ground" while the view was ~98,000 km out (mid-animation or capped).
8. **The camera can pass into buildings** (wheel-zooming in Manhattan ended inside a tower).

### D. Data and servers
1. **The live site sent a request to `overpass-api.de`**, the server that banned this machine. The queue's ban list
   lives in `localStorage`, which a new origin (the deployed site) does not have. Remove that server from
   `OVERPASS_API_URLS` in `src/config/endpoints.js:53`.
2. **No water on rivers** (the Amazon included): neither Cesium's water mask nor the lakes data has them. The land
   cover image the trees already fetch has a water class that could fill this.

## Progress (16 Dec 2026, not yet deployed)

Done, tested in the local preview:
- Caching headers in `vercel.json` (assets immutable for a year, Cesium a week, Moon/Sun/lakes 30 days, page and
  service worker always fresh).
- `overpass-api.de` removed from the Overpass list.
- Shoelace bundled (only switch, range, spinner, icon) and its three icons served from `public/icons/`: no requests
  to jsdelivr.
- FPS chip says "Idle" when resting (hidden below 760 px wide).
- Loading screen waits for the globe's tiles (steady for 1 s, 15 s at most) and shows progress (`boot.js`).
- "Go to map": text fades first, then the picture dissolves while the camera eases in; the map starts on the whole
  Earth, on its daylit side (old default links included).
- Zoom buttons: half a level a click.
- Moon 8k: its mipmaps are built by the browser and uploaded one per frame (was one `generateMipmap` call). Looks
  right; the freeze itself not re-measured (the window was throttled during the test).
- Wave patch sits on the highest water within its reach: no more crests with black holes over an uneven sea floor.
- One name ("Twin Earth"), an SVG logo (panel, landing header, favicon), theme colour, fixed og:url/og:image,
  dark-theme Go/Find buttons, coordinates and status in the body font.
- Toolbar wraps instead of covering the panel button; on narrow screens it steps aside while the panel is open.

- Instruments in the bottom-right corner (`src/app/instruments.js`): the compass on the ground, a flight panel in the
  air (artificial horizon, heading tape, height, ground elevation, climb rate, speed), and one round locator in
  orbit, at the Moon or the Sun and on the way between (north ring, markers for the Sun and the Earth, height or
  distance in km / light-seconds / AU). They swap by height with a margin at each boundary, cross-fade, can be
  pinned and switched to feet and knots from a small menu, and become one line on phones.

- Landmarks (`src/app/landmarks.js`, `landmarkShapes.js`): hand-built Statue of Liberty, Eiffel Tower, the three Giza
  pyramids and Christ the Redeemer, standing on the terrain; and generic models by type (tower, obelisk, lighthouse,
  statue, column) at the real height for notable OpenStreetMap things (those with a Wikidata entry), fetched a 20 km
  tile at a time through the shared Overpass queue and kept a month. Follows the 3D buildings switch.
- Wave patch no longer draws over land (a land mask from the terrain's water mask): low islands stay dry.

Still to do: landing page that does not run the app (A3/Phase 2.2), Land/zoom long tasks (Phase 3.2), memory caps,
camera vs buildings, the toolbar's grouping and labels, clouds close up, night cities, rivers.

## Plan, in order

Each step is small enough for one session and ends with its own check.

### Phase 1: quick wins (no visible change of design)
1. **Caching headers** (`vercel.json`): `/assets/*` and fingerprinted files `public, max-age=31536000, immutable`;
   `/cesium/*`, `/moon/*`, `/sun/*`, `/lakes/*` long caching too (rename on change, e.g. `?v=` or a folder version).
   Keep `index.html` at `max-age=0`. Check: second visit loads with ~0 transferred bytes for static files.
2. **Remove `overpass-api.de`** from the Overpass list. Check: no request to it from a fresh browser profile.
3. **Bundle Shoelace and the icons** instead of the CDN autoloader: import only the components used; ship the dozen
   icons as local SVGs. Check: 0 requests to jsdelivr; same look.
4. **Cache the weather forecast** for an hour (in `localStorage`, keyed by a coarse lat/lon). Check: reloads do not
   call open-meteo again within the hour.
5. **FPS chip**: show it only in a debug/advanced mode, or show "Idle" instead of "1 FPS" when drawing on demand.

### Phase 2: loading and the "Go to map" moment
1. **Real readiness for the loading screen** (`src/app/boot.js:150-160`): hide when the globe's tiles for the first
   view are in (`scene.globe.tilesLoaded` true for a few consecutive frames), the base imagery has its first level,
   and the cloud texture is uploaded, with a hard cap (~12 s) and a progress indicator (share of tiles loaded) rather
   than a spinner. Check: no visible tile pop-in after the loader goes.
2. **Landing page that does not run the app**: a still image or short video of the globe for the hero; start the
   Cesium app only when "Go to map" is pressed (or after first idle), loading behind the button. Check: landing page
   heap well under 40 MB, interactive in under 1.5 s.
3. **Seamless "Go to map"**: fade the landing text out completely first (≈250 ms), then fly the camera from the hero
   framing to the map's start view (whole globe, sunlit side), no overlap of text and globe. If the app is not ready
   yet, hold on a clean globe with the progress bar.
4. **Start view**: the whole Earth, centred on the sunlit side or the visitor's region, not a close-up of Africa.

### Phase 3: smoothness
1. **Moon 8k image**: decode with `createImageBitmap` off the main thread and upload in tiles (or use a KTX2/basis
   compressed texture); keep the 2k until the 8k is ready. Check: flight to the Moon with no frame over 50 ms.
2. **Find the Land/zoom long tasks**: record a performance trace of Land in Manhattan; likely candidates are building
   tileset parsing, tree cell planting (`trees.js` builds per cell on the main thread), sampleTerrain calls, and the
   imagery colour-match worker results. Move the heavy ones into workers or time-slice them (as the far forest now
   is). Check: Land with no frame over 50 ms.
3. **Memory**: cap the tile caches (`scene.globe.tileCacheSize`, the 3D tiles `cacheBytes`/`maximumCacheOverflowBytes`),
   release the Moon/Sun high-res textures when far from them, drop far tree regions promptly. Check: after a Moon
   trip and back, heap returns near the Manhattan baseline.
4. **Zoom steps**: make the zoom buttons move by a fraction of the current height (e.g. ×0.5 / ×2) with easing.
5. **Camera vs buildings**: keep the camera out of 3D buildings (pick depth along the view ray before zooming in, or a
   minimum distance to the picked surface).

### Phase 4: look and feel
1. **Brand**: one name ("Twin Earth"), a real logo (an SVG mark: a globe with a twin orbit or a split day/night
   sphere), used in the panel header, the landing page, the favicon (SVG + 180 px Apple icon + manifest + theme colour).
2. **Top bar redesign**: group by purpose (Navigate: globe/land; Sky: sunrise, aurora, moon, sun; Capture: picture,
   fullscreen), with labels on hover that are styled tooltips, larger hit areas, a frosted dark background matching
   the panel, and wrapping/collapsing into a "more" menu at narrow widths so it never covers the panel button.
3. **Control panel**: consistent padding (16 px), a type scale (title / section / label / value), dark-theme buttons
   instead of default cyan, coordinates in the body font, zoom shown as height ("1.2 km up") instead of "-2.30",
   sections that collapse, the status line removed or turned into a subtle toast.
4. **Clouds close up**: fix the streaks of the half-resolution volumetric pass (upsample with depth-aware filtering
   and less vertical stretch of the noise), or fade the volume out below ~3,000 km in favour of the flat cloud layer.
5. **Night cities**: lit windows on buildings at night (a cheap emissive pattern in the building shader, driven by
   the Sun's elevation), and the existing city-lights texture under them.

### Phase 5: water
1. **Rivers from land cover**: the 10 m land cover image the trees already fetch has a water class; use it as a water
   mask near the camera so wide rivers (the Amazon, the Nile) get the sea's shading.

## How to re-measure (same views every time)

- Fresh load of `/map#3/20/10/0/0`: time until the loader hides, and tiles loaded at that moment.
- `/map#15/40.7480/-73.9860/55/30` (Manhattan): idle frames, zoom in/out with the wheel for 5 s, then the Land button.
- Fly to the Moon, then the Sun, from Manhattan.
- `/map#15/0.5/24.0/80/0` (Congo forest), low over the trees, and the horizon view.
- For each: frames per second, frames over 50 ms, longest main-thread task, JS heap, requests by host.
- Measure with the browser window in front (a hidden window throttles to ~1 fps and makes numbers meaningless).
