export function renderAppShell() {
  document.body.classList.add('sl-theme-dark');

  const app = document.querySelector('#app');
  if (!app) {
    throw new Error('Missing #app root element');
  }

  app.innerHTML = `
    <div id="landing-page" class="landing-overlay">
      <div class="landing-scroll-container">
        <header id="landing-header" class="landing-header">
          <div class="header-inner">
            <h1 class="brand-logo"><img class="brand-mark" src="/favicon.svg" width="28" height="28" alt="" />Twin Earth</h1>
            <button id="go-to-map-nav" class="btn-primary mini-btn">Go to map</button>
          </div>
        </header>

        <section class="hero-section">
          <div class="hero-content">
            <h1 class="brand-logo mega-logo">Twin Earth</h1>
            <p class="hero-tagline">A real-time 3D digital twin of Earth.</p>
            <button id="go-to-map-hero" class="btn-primary mega-btn">Go to map</button>
          </div>
        </section>

        <section class="content-section full-bleed-grid" id="about-idea">
          <div class="text-side">
            <h2 class="reveal-item">About the Idea</h2>
            <p class="reveal-item" style="--delay: 1">
              The Artemis II mission serves as a silent, powerful reminder of our place
              in the cosmos. As the Orion capsule arcs around the lunar far side,
              the view of Earth rising over the moon’s desolate horizon offers a
              perspective of profound fragility and interconnectedness. This project
              draws its life from that silver lunar light and the deep, velvet
              stillness of space.
            </p>
            <p class="reveal-item" style="--delay: 2">
              Every line and visual here is a tribute to that celestial journey. It
              is an attempt to capture the "overview effect"—that moment when
              borders vanish and all that remains is a radiant, swirling marble
              pulsing against the dark. This is a space built for those who still
              look up and find wonder in the reach toward the unknown.
            </p>
          </div>
          <div class="image-side reveal-item" style="--delay: 3">
            <img src="/src/assets/images/earth-from-artimis.png" alt="View of Earth from Lunar Orbit" class="artemis-full-img" />
          </div>
        </section>

        <section class="content-section full-bleed-grid" id="about-me">
          <div class="image-side reveal-item spec-sheet-side" style="--delay: 1">
            <img
              src="/src/assets/images/engg-spec-sheet.png"
              alt="Engineering specification sheet"
              class="artemis-full-img spec-sheet-cover"
            />
          </div>

          <div class="text-side">
            <h2 class="reveal-item">About Me</h2>
            <p class="reveal-item" style="--delay: 1">
              I’m a software engineer with an artistic heart and a chronic habit of
              over-engineering anything that moves. My work lives at the intersection
              of rigid logic and the expansive, quiet wonder of the night sky. I
              don't just build tools; I craft digital environments where technical
              precision meets a distinct visual soul.
            </p>
            <p class="reveal-item" style="--delay: 2">
              Whether I’m architecting a complex system or refining a
              micro-interaction, I treat every project like a mission to the stars.
              To me, "good enough" is a missed opportunity to reach a little further
              into the dark and pull back something brilliant.
            </p>

            <div class="about-links reveal-item" style="--delay: 3" aria-label="Contact links">
              <a class="icon-link" href="mailto:syedibrahimshah067@gmail.com" aria-label="Email syedibrahimshah067@gmail.com">
                <sl-icon name="envelope"></sl-icon>
                <span>syedibrahimshah067@gmail.com</span>
              </a>
              <a class="icon-link" href="https://instagram.com/syed_ahmedibrahim" target="_blank" rel="noreferrer" aria-label="Instagram syed_ahmedibrahim">
                <sl-icon name="instagram"></sl-icon>
                <span>syed_ahmedibrahim</span>
              </a>
              <a class="icon-link" href="https://github.com/father_hardstone" target="_blank" rel="noreferrer" aria-label="GitHub father_hardstone">
                <sl-icon name="github"></sl-icon>
                <span>father_hardstone</span>
              </a>
            </div>
          </div>
        </section>

        <footer class="landing-footer">
          <div class="container">
            <p>&copy; 2026 Twin Earth Project.</p>
            <p class="credit">
              Made by <a href="https://github.com/father-hardstone" target="_blank" rel="noreferrer">father-hardstone</a> on GitHub
            </p>
          </div>
        </footer>
      </div>
    </div>

    <div id="initial-loader" class="map-loader">
      <sl-spinner></sl-spinner>
      <span>Initializing Twin Earth...</span>
    </div>

    <div id="map" aria-label="Interactive 3D map of Earth"></div>

    <aside class="map-hud map-hud--right" aria-label="Map controls">
      <div class="map-hud__toolbar">
        <div id="fps-monitor" class="map-hud__chip" aria-label="Frames per second">0 FPS</div>
        <button id="btn-view-mode" data-earth-only class="map-hud__btn" type="button" aria-label="View mode" data-tip="View mode" data-key="V" aria-haspopup="menu" aria-expanded="false" aria-controls="view-mode-menu"></button>
        <span class="map-hud__gap" data-earth-only aria-hidden="true"></span>
        <button id="btn-land" data-earth-only class="map-hud__btn" type="button" aria-label="Land on the surface, then fly with W A S D" data-tip="Land on the surface, then fly with W A S D"></button>
        <button id="btn-sun-event" data-earth-only class="map-hud__btn" type="button" aria-label="Go to the nearest sunrise or sunset" data-tip="Go to the nearest sunrise or sunset"></button>
        <button id="btn-aurora" data-earth-only class="map-hud__btn" type="button" aria-label="Go to the nearest northern or southern lights" data-tip="Go to the nearest northern or southern lights"></button>
        <span class="map-hud__gap" aria-hidden="true"></span>
        <button id="btn-moon-marker" class="map-hud__btn" type="button" aria-label="Point out where the Moon is" data-tip="Point out where the Moon is" aria-pressed="false"></button>
        <button id="btn-earth-moon" class="map-hud__btn" type="button" aria-label="See the Earth and the Moon together" data-tip="See the Earth and the Moon together"></button>
        <button id="btn-moon" class="map-hud__btn" type="button" aria-label="Fly to the Moon" data-tip="Fly to the Moon, and stay with it"></button>
        <button id="btn-sun-fly" class="map-hud__btn" type="button" aria-label="Fly to the Sun" data-tip="Fly to the Sun, and stay with it"></button>
        <button id="btn-earth-home" class="map-hud__btn" type="button" aria-label="Back to the Earth" data-tip="Back to the Earth" hidden></button>
        <span class="map-hud__gap" aria-hidden="true"></span>
        <button id="btn-capture" class="map-hud__btn" type="button" aria-label="Save a picture of this view" data-tip="Save a picture of this view" aria-haspopup="menu" aria-expanded="false"></button>
        <button id="btn-fullscreen" class="map-hud__btn" type="button" aria-label="Fullscreen" data-tip="Fullscreen" data-key="F"></button>
      </div>
      <div id="view-mode-menu" class="mode-menu" role="menu" aria-label="View mode" hidden>
        <div id="view-mode-list"></div>
        <label class="mode-menu__row">
          <span><strong>Hold tilt</strong><small>Keep the angle you look down at, whatever you drag.</small></span>
          <sl-switch id="hold-tilt"></sl-switch>
        </label>
        <dl class="mode-menu__help">
          <dt>Drag</dt><dd>move over the globe, or look around near the ground</dd>
          <dt>Right-drag</dt><dd>swing around the spot you look at</dd>
          <dt>Wheel</dt><dd>zoom</dd>
          <dt>W A S D</dt><dd>fly, below 100 km</dd>
        </dl>
      </div>
      <div id="picture-menu" class="mode-menu" role="menu" aria-label="Save a picture" hidden></div>
      <div class="map-hud__stack" role="group" aria-label="Zoom and rotation controls">
        <button id="btn-zoom-in" class="map-hud__btn map-hud__btn--stack" type="button" aria-label="Zoom in" data-tip="Zoom in" data-key="+" data-tip-side="left"></button>
        <button id="btn-zoom-out" class="map-hud__btn map-hud__btn--stack" type="button" aria-label="Zoom out" data-tip="Zoom out" data-key="-" data-tip-side="left"></button>
        <button id="btn-reset-north" class="map-hud__btn map-hud__btn--stack" type="button" aria-label="Turn to face north" data-tip="Turn to face north" data-key="N" data-tip-side="left"></button>
        <button id="btn-tilt" class="map-hud__btn map-hud__btn--stack" type="button" aria-label="Tilt the view" data-tip="Tilt the view" data-key="T" data-tip-side="left"></button>
      </div>
    </aside>

    <div id="toast" class="toast" role="status"></div>

    <div id="compass-3d" class="compass-3d" aria-label="3D compass" data-tip="Compass: click to face north" data-tip-side="left">
      <div class="compass-3d__shadow" aria-hidden="true"></div>
      <div class="compass-3d__stage">
        <div id="compass-3d-model" class="compass-3d__model" aria-hidden="true">
          <div class="compass-3d__ring"></div>
          <div class="compass-3d__face">
            <div class="compass-3d__ticks"></div>
            <div class="compass-3d__cardinal compass-3d__cardinal--n">N</div>
            <div class="compass-3d__cardinal compass-3d__cardinal--e">E</div>
            <div class="compass-3d__cardinal compass-3d__cardinal--s">S</div>
            <div class="compass-3d__cardinal compass-3d__cardinal--w">W</div>
            <div class="compass-3d__needle"></div>
            <div class="compass-3d__cap"></div>
          </div>
        </div>
      </div>
    </div>

    <div id="instruments" class="inst" data-set="ground" aria-label="Instruments">
      <!-- Ground: the heading in words, above the compass. -->
      <div id="inst-heading" class="inst__chip" aria-live="off">N 000°</div>

      <!-- Air: artificial horizon, heading tape, height. -->
      <div id="inst-air" class="inst__panel inst__panel--air" aria-label="Flight instruments">
        <div class="tape">
          <div id="inst-tape" class="tape__scale"></div>
          <div class="tape__caret"></div>
          <div id="inst-tape-box" class="tape__box">000</div>
        </div>
        <div class="air__body">
          <div class="ball" aria-hidden="true">
            <canvas id="inst-ball-canvas" class="ball__canvas" width="144" height="144"></canvas>
            <div class="ball__shade"></div>
            <div class="ball__plane"></div>
          </div>
          <dl class="readouts">
            <div class="readouts__main"><dt>Height</dt><dd id="inst-alt">–</dd></div>
            <div><dt id="inst-vs-arrow" class="vs" data-dir="level">Climb</dt><dd id="inst-vs">0 m/s</dd></div>
            <div><dt>Speed</dt><dd id="inst-speed">–</dd></div>
            <div class="readouts__small"><dd id="inst-elev">Ground –</dd></div>
          </dl>
        </div>
      </div>

      <!-- Orbit, a body, or in flight between them: one round locator. -->
      <div id="inst-orbit" class="inst__panel inst__panel--orbit" aria-label="Orientation" data-tip="Click to face north" data-tip-side="left">
        <div class="orb__text">
          <div id="inst-orb-title" class="orb__title">Orbit</div>
          <div id="inst-orb-value" class="orb__value">–</div>
          <div id="inst-orb-sub" class="orb__sub"></div>
        </div>
        <div class="orb__dial" aria-hidden="true">
          <div id="inst-ring" class="orb__ring"><b>N</b></div>
          <div class="orb__cross"></div>
          <i id="inst-sun" class="orb__mark orb__mark--sun" title="Sun"></i>
          <i id="inst-earth" class="orb__mark orb__mark--earth" title="Earth" hidden></i>
        </div>
      </div>

      <!-- Phones: one line. -->
      <div id="inst-strip" class="inst__strip" role="button" tabindex="0" aria-label="Heading and height: tap to face north">N 000°</div>

      <button id="inst-menu-btn" class="inst__menubtn" type="button" aria-label="Instrument settings" aria-expanded="false" aria-controls="inst-menu">
        <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="13" cy="8" r="1.4"/></svg>
      </button>
      <div id="inst-menu" class="inst__menu" role="menu" hidden>
        <div class="inst__menu-title">Show</div>
        <button type="button" data-pin="auto" role="menuitemradio">Automatic</button>
        <button type="button" data-pin="ground" role="menuitemradio">Compass</button>
        <button type="button" data-pin="air" role="menuitemradio">Flight</button>
        <button type="button" data-pin="orbit" role="menuitemradio">Orbit</button>
        <div class="inst__menu-title">Units</div>
        <div class="inst__menu-pair">
          <button type="button" data-units="metric" role="menuitemradio">Metric</button>
          <button type="button" data-units="imperial" role="menuitemradio">Feet, knots</button>
        </div>
      </div>
    </div>

    <button id="toggle-controls" class="controls-fab" type="button" aria-label="Open the control panel">
      <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" fill="currentColor" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path fill-rule="evenodd" d="M10.5 1a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-1 0V4H1.5a.5.5 0 0 1 0-1H10V1.5a.5.5 0 0 1 .5-.5M12 3.5a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 0 1h-2a.5.5 0 0 1-.5-.5m-6.5 2A.5.5 0 0 1 6 6v1.5h8.5a.5.5 0 0 1 0 1H6V10a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5M1 8a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 0 1h-2A.5.5 0 0 1 1 8m9.5 2a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-1 0V13H1.5a.5.5 0 0 1 0-1H10v-1.5a.5.5 0 0 1 .5-.5m1.5 2.5a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 0 1h-2a.5.5 0 0 1-.5-.5"/>
      </svg>
    </button>

    <aside id="side-panel" class="panel glass">
      <header class="panel-header">
        <div class="panel-header__title">
          <img class="panel-header__icon" src="/favicon.svg" width="26" height="26" alt="" />
          <h1 id="back-to-landing">Twin Earth</h1>
        </div>
        <button id="close-controls" class="btn-icon" aria-label="Close panel">
          <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2" fill="none"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </header>

      <!-- Navigation Hub -->
      <section class="nav-hub">
        <div class="coords-dms" id="coords-dms">0° 0' 0" N, 0° 0' 0" E</div>
        
        <div class="search-group">
          <div class="input-row">
            <label class="coord-field"><span>Lat</span>
              <input type="text" inputmode="decimal" id="input-lat" class="search-input" aria-label="Latitude" autocomplete="off">
            </label>
            <label class="coord-field"><span>Lng</span>
              <input type="text" inputmode="decimal" id="input-lng" class="search-input" aria-label="Longitude" autocomplete="off">
            </label>
            <button id="btn-go-coords" class="btn-go" type="button" title="Go to these coordinates">Go</button>
          </div>
          <div class="input-row" data-earth-only>
            <input type="text" id="input-place" placeholder="Search any place" class="search-input" aria-label="Search any place" autocomplete="off">
            <button id="btn-pin-location" class="btn-go" type="button" title="Find this place">Find</button>
          </div>
        </div>
      </section>

      <section class="controls-section">
        <div class="controls-scroll">
          <!-- Zoom -->
          <div class="control-row-complex">
            <div class="control-row-header">
              <span>Zoom</span>
              <div class="control-row-actions">
                <input id="zoom-value" class="value-badge value-input" type="text" inputmode="decimal" autocomplete="off" aria-label="Zoom level" title="Click to type an exact value">
                <button id="btn-reset-zoom" class="btn-reset" type="button" title="Reset Zoom" aria-label="Reset Zoom">↺</button>
              </div>
            </div>
            <div class="range-stepper">
              <button id="btn-zoom-dec" class="range-stepper__btn" type="button" aria-label="Decrease zoom">−</button>
              <sl-range id="zoom-range" min="-2.3" max="21.9" step="0.01" value="2" tooltip="none" aria-label="Zoom"></sl-range>
              <button id="btn-zoom-inc" class="range-stepper__btn" type="button" aria-label="Increase zoom">+</button>
            </div>
            <p class="control-note"><strong id="height-value">–</strong> above ground</p>
          </div>

          <!-- Pitch -->
          <div class="control-row-complex">
            <div class="control-row-header">
              <span>Pitch</span>
              <div class="control-row-actions">
                <input id="pitch-value" class="value-badge value-input" type="text" inputmode="decimal" autocomplete="off" aria-label="Pitch in degrees" title="Click to type an exact value">
                <button id="btn-reset-pitch" class="btn-reset" type="button" title="Reset Pitch" aria-label="Reset Pitch">↺</button>
              </div>
            </div>
            <div class="range-stepper">
              <button id="btn-pitch-dec" class="range-stepper__btn" type="button" aria-label="Decrease pitch">−</button>
              <sl-range id="pitch-range" min="0" max="89" step="0.5" value="0" tooltip="none" aria-label="Pitch"></sl-range>
              <button id="btn-pitch-inc" class="range-stepper__btn" type="button" aria-label="Increase pitch">+</button>
            </div>
          </div>

          <!-- FOV -->
          <div class="control-row-complex">
            <div class="control-row-header">
              <span>Field of View</span>
              <div class="control-row-actions">
                <input id="fov-value" class="value-badge value-input" type="text" inputmode="decimal" autocomplete="off" aria-label="Field of view in degrees" title="Click to type an exact value">
                <button id="btn-reset-fov" class="btn-reset" type="button" title="Reset FOV" aria-label="Reset FOV">↺</button>
              </div>
            </div>
            <div class="range-stepper">
              <button id="btn-fov-dec" class="range-stepper__btn" type="button" aria-label="Decrease field of view">−</button>
              <sl-range id="fov-range" min="30" max="120" step="1" value="60" tooltip="none" aria-label="Field of view"></sl-range>
              <button id="btn-fov-inc" class="range-stepper__btn" type="button" aria-label="Increase field of view">+</button>
            </div>
          </div>

          <hr class="separator" data-earth-only />

          <!-- Core Toggles -->
          <div class="control-row" data-earth-only data-tip="Plain dark map with place names instead of satellite pictures">
            <span>Dark Matter View</span>
            <sl-switch id="view-dark"></sl-switch>
          </div>
          <div id="day-night-container" class="day-night-group" data-earth-only>
            <div class="control-row" data-tip="The Sun moves in real time. Off: it stands still">
              <span>Live Sun position</span>
              <sl-switch id="light-realtime"></sl-switch>
            </div>
            <div class="control-row" data-tip="See the other half of the day">
              <span>Swap day and night</span>
              <sl-switch id="light-toggle"></sl-switch>
            </div>
          </div>
        </div>

        <div class="settings-menus" data-earth-only role="group" aria-label="Additional settings">
          <button
            id="btn-env-settings" data-tip="Atmosphere, clouds, place names, auto-spin"
            class="settings-menu-trigger"
            type="button"
            aria-expanded="false"
            aria-controls="menu-env-settings"
          >
            <span>Environment Settings</span>
            <svg class="settings-menu-trigger__chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
              <path fill="currentColor" d="M8.12 9.29 12 13.17l3.88-3.88a1 1 0 1 1 1.42 1.41l-4.59 4.59a1 1 0 0 1-1.42 0L6.7 10.7a1 1 0 0 1 1.42-1.41z"/>
            </svg>
          </button>
          <button
            id="btn-terrain-settings" data-tip="Mountains and 3D buildings"
            class="settings-menu-trigger"
            type="button"
            aria-expanded="false"
            aria-controls="menu-terrain-settings"
          >
            <span>Terrain &amp; 3D Settings</span>
            <svg class="settings-menu-trigger__chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
              <path fill="currentColor" d="M8.12 9.29 12 13.17l3.88-3.88a1 1 0 1 1 1.42 1.41l-4.59 4.59a1 1 0 0 1-1.42 0L6.7 10.7a1 1 0 0 1 1.42-1.41z"/>
            </svg>
          </button>
        </div>
      </section>

      <section class="locations-section" data-earth-only>
        <h3>Featured Explorations</h3>
        <div id="locations" class="locations-grid">
          <!-- Buttons injected here -->
        </div>
      </section>

      <div id="status" class="status-bar" role="status" aria-live="polite">
        Ready
      </div>

      <div id="menu-env-settings" class="panel-flyout" aria-hidden="true">
        <button class="panel-flyout__backdrop" type="button" aria-label="Close environment settings"></button>
        <div class="panel-flyout__sheet" role="dialog" aria-labelledby="menu-env-title">
          <header class="panel-flyout__header">
            <h2 id="menu-env-title" class="panel-flyout__title">Environment Settings</h2>
            <button class="panel-flyout__close btn-icon" type="button" aria-label="Close environment settings">
              <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2" fill="none"><path d="M18 6L6 18M6 6l12 12"/></svg>
            </button>
          </header>
          <div class="panel-flyout__body">
            <div class="control-row" data-tip="Sky, haze and clouds. Off shows the bare planet">
              <span>Atmosphere</span>
              <sl-switch id="atmos-toggle" checked></sl-switch>
            </div>
            <div class="control-row" data-tip="Borders, place names and roads">
              <span>Cartography</span>
              <sl-switch id="labels-toggle"></sl-switch>
            </div>
            <div class="control-row" data-tip="Clouds and their shadows">
              <span>Clouds</span>
              <sl-switch id="clouds-toggle"></sl-switch>
            </div>
            <div class="control-row" data-tip="Northern and southern lights, where NOAA forecasts them">
              <span>Aurora</span>
              <sl-switch id="aurora-toggle"></sl-switch>
            </div>
            <div class="control-row" data-tip="Turn the globe slowly by itself">
              <span>Auto-spin</span>
              <sl-switch id="spin-toggle"></sl-switch>
            </div>
          </div>
        </div>
      </div>

      <div id="menu-terrain-settings" class="panel-flyout" aria-hidden="true">
        <button class="panel-flyout__backdrop" type="button" aria-label="Close terrain settings"></button>
        <div class="panel-flyout__sheet" role="dialog" aria-labelledby="menu-terrain-title">
          <header class="panel-flyout__header">
            <h2 id="menu-terrain-title" class="panel-flyout__title">Terrain &amp; 3D Settings</h2>
            <button class="panel-flyout__close btn-icon" type="button" aria-label="Close terrain settings">
              <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2" fill="none"><path d="M18 6L6 18M6 6l12 12"/></svg>
            </button>
          </header>
          <div class="panel-flyout__body">
            <div class="control-row" data-tip="Real mountains and valleys. Off makes the ground flat">
              <span>3D Terrain</span>
              <sl-switch id="terrain-toggle"></sl-switch>
            </div>
            <div class="control-row" data-tip="Buildings in cities, when you are close enough">
              <span>3D Buildings</span>
              <sl-switch id="buildings-toggle"></sl-switch>
            </div>
            <div class="control-row" data-tip="3D trees close to the ground: forests, and trees mapped in OpenStreetMap">
              <span>3D Trees (test)</span>
              <sl-switch id="trees-toggle"></sl-switch>
            </div>
            <p class="control-hint">Photorealistic mesh in major cities (Google) plus OpenStreetMap footprints elsewhere.</p>
            <div class="control-row" id="water-row">
              <span>Animated water</span>
              <sl-switch id="water-toggle"></sl-switch>
            </div>
          </div>
        </div>
      </div>
    </aside>
  `;
}
