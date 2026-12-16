import { VIEW_MODES } from './steering.js';

const icon = (body) =>
  `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

const CRESCENT = 'M18.2 14.4A7 7 0 0 1 9.6 5.8a7 7 0 1 0 8.6 8.6z';
const ICONS = {
  // Globe with a level ring: steady when you are close
  auto: icon('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.3 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.3-3.8-8.5s1.2-6.1 3.8-8.5z"/>'),
  // Arrow under an N
  north: icon('<path d="M12 9.5 16.5 21 12 18.3 7.5 21z"/><path d="M10 6.5v-4l4 4v-4"/>'),
  // Arrows every way
  free: icon('<path d="M12 3v18M3 12h18M9.5 5.5 12 3l2.5 2.5M9.5 18.5 12 21l2.5-2.5M5.5 9.5 3 12l2.5 2.5M18.5 9.5 21 12l-2.5 2.5"/>'),
  'btn-capture': icon('<path d="M4.5 7.5h3L9 5h6l1.5 2.5h3A1.5 1.5 0 0 1 21 9v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V9a1.5 1.5 0 0 1 1.5-1.5z"/><circle cx="12" cy="13" r="3.6"/>'),
  'btn-land': icon('<path d="M12 2.8a5.4 5.4 0 0 1 5.4 5.4c0 3.7-5.4 8.6-5.4 8.6s-5.4-4.9-5.4-8.6A5.4 5.4 0 0 1 12 2.8z"/><circle cx="12" cy="8.2" r="1.7"/><path d="M3 20.8h18"/>'),
  'btn-sun-event': icon('<path d="M6.5 16.5a5.5 5.5 0 0 1 11 0"/><path d="M2.5 16.5h19M7 20.5h10M12 4v3.2M4.5 8.5l1.9 1.9M19.5 8.5l-1.9 1.9"/>'),
  'btn-aurora': icon('<path d="M3 15c2.5-6 5.5-8 9-7s6 0 9-3M5 8v5.5M9 8.5v6M13 9v5.5M17 8v5M3 20.5h18"/>'),
  'btn-moon-marker': icon(`<path transform="translate(2.6 2.6) scale(.78)" d="${CRESCENT}"/><path d="M3 7V4.5A1.5 1.5 0 0 1 4.5 3H7M17 3h2.5A1.5 1.5 0 0 1 21 4.5V7M21 17v2.5a1.5 1.5 0 0 1-1.5 1.5H17M7 21H4.5A1.5 1.5 0 0 1 3 19.5V17"/>`),
  'btn-earth-moon': icon('<circle cx="9.5" cy="14" r="6.5"/><path d="M3 14h13M9.5 7.5c1.9 1.8 2.8 4 2.8 6.5s-.9 4.7-2.8 6.5c-1.9-1.8-2.8-4-2.8-6.5s.9-4.7 2.8-6.5z"/><circle cx="19" cy="5" r="2.2" fill="currentColor"/>'),
  'btn-sun-fly': icon('<circle cx="14" cy="10" r="4.2"/><path d="M14 2.5v1.6M14 15.9v1.6M6.5 10h1.6M19.9 10h1.6M8.7 4.7l1.1 1.1M18.2 14.2l1.1 1.1M8.7 15.3l1.1-1.1M18.2 5.8l1.1-1.1M3 21l5-5M3.5 16.5H8V21"/>'),
  'btn-earth-home': icon('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5s1.2-6.2 3.6-8.5z"/>'),
  'btn-moon': icon(`<path transform="translate(4.2 -1.8) scale(.92)" d="${CRESCENT}"/><path d="M3 21l6-6M4.5 15H9v4.5"/>`),
  'btn-fullscreen': icon('<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/>'),
  exitFullscreen: icon('<path d="M9 4v3.5A1.5 1.5 0 0 1 7.5 9H4M20 9h-3.5A1.5 1.5 0 0 1 15 7.5V4M15 20v-3.5a1.5 1.5 0 0 1 1.5-1.5H20M4 15h3.5A1.5 1.5 0 0 1 9 16.5V20"/>'),
  'btn-zoom-in': icon('<path d="M12 5.5v13M5.5 12h13"/>'),
  'btn-zoom-out': icon('<path d="M5.5 12h13"/>'),
  'btn-reset-north': icon('<g id="north-needle"><path d="M12 3.5 15.3 12H8.7z" fill="#ff7a7a" stroke="#ff7a7a"/><path d="M12 20.5 8.7 12h6.6z"/></g>'),
  tilted: icon('<path d="M2.5 17.5 7.5 7.5h9l5 10zM5 12.5h14M10.4 7.5 9 17.5M13.6 7.5l1.4 10"/>'),
  topDown: icon('<rect x="4.5" y="4.5" width="15" height="15" rx="1.2"/><path d="M9.5 4.5v15M14.5 4.5v15M4.5 9.5h15M4.5 14.5h15"/>')
};

// The same two buttons, as they read on the Moon: find the Earth, show the Earth.
const FIND_EARTH = icon('<circle cx="12" cy="12" r="5.6"/><path d="M6.4 12h11.2M12 6.4c1.5 1.5 2.2 3.5 2.2 5.6s-.7 4.1-2.2 5.6c-1.5-1.5-2.2-3.5-2.2-5.6s.7-4.1 2.2-5.6zM3 7V4.5A1.5 1.5 0 0 1 4.5 3H7M17 3h2.5A1.5 1.5 0 0 1 21 4.5V7M21 17v2.5a1.5 1.5 0 0 1-1.5 1.5H17M7 21H4.5A1.5 1.5 0 0 1 3 19.5V17"/>');
const SHOW_EARTH = icon('<circle cx="14" cy="9.5" r="5.5"/><path d="M8.5 9.5h11M14 4c1.6 1.5 2.4 3.4 2.4 5.5S15.6 13.5 14 15c-1.6-1.5-2.4-3.4-2.4-5.5S12.4 5.5 14 4z"/><path d="M3 21a8 8 0 0 1 8-6" />');

const MODE_TEXT = {
  auto: ['Auto', 'Rolls freely from far away. Close in, the horizon stays level and your heading holds.'],
  north: ['North up', 'North is always at the top. The globe turns around its poles.'],
  free: ['Free', 'Rolls like a ball at any distance. Nothing is held.']
};

const isTyping = (el) => el?.closest?.('input, textarea, select, sl-range, sl-switch, [contenteditable]');

export function bindToolbar(ctx) {
  const { elements } = ctx;
  const byId = (id) => document.getElementById(id);
  for (const id of Object.keys(ICONS)) if (id.startsWith('btn-')) byId(id).innerHTML = ICONS[id];

  // ---- messages: the status line sits inside the panel, so show it on the map while the panel is closed ----
  const toast = byId('toast');
  let toastTimer = 0;
  new MutationObserver(() => {
    const text = elements.status.textContent.trim();
    const quiet = text === 'Ready' || text.startsWith('Loading') || !elements.sidePanel.classList.contains('is-hidden');
    window.clearTimeout(toastTimer);
    if (quiet) return toast.classList.remove('is-on');
    toast.textContent = text;
    toast.classList.add('is-on');
    toastTimer = window.setTimeout(() => toast.classList.remove('is-on'), 4500);
  }).observe(elements.status, { childList: true, characterData: true, subtree: true });

  let sayTimer = 0;
  const say = (text, ms = 3500) => {
    elements.status.textContent = text;
    window.clearTimeout(sayTimer);
    sayTimer = window.setTimeout(() => { elements.status.textContent = 'Ready'; }, ms);
  };

  // ---- view mode ----
  const modeBtn = byId('btn-view-mode');
  const menu = byId('view-mode-menu');
  byId('view-mode-list').innerHTML = VIEW_MODES.map(
    (m) => `<button type="button" class="mode-item" role="menuitemradio" data-mode="${m}">${ICONS[m]}<span><strong>${MODE_TEXT[m][0]}</strong><small>${MODE_TEXT[m][1]}</small></span></button>`
  ).join('');
  const openMenu = (open) => {
    menu.hidden = !open;
    modeBtn.setAttribute('aria-expanded', String(open));
  };
  modeBtn.addEventListener('click', () => openMenu(menu.hidden));
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !modeBtn.contains(e.target)) openMenu(false);
  });
  const setMode = (mode) => ctx.steering?.set({ mode });
  menu.addEventListener('click', (e) => {
    const mode = e.target.closest('[data-mode]')?.dataset.mode;
    if (!mode) return;
    setMode(mode);
    openMenu(false);
  });
  const holdTilt = byId('hold-tilt');
  holdTilt.addEventListener('sl-change', () => ctx.steering?.set({ holdTilt: holdTilt.checked }));

  // ---- moving the view ----
  // Half a zoom level a click (x1.4 nearer or farther): whole levels (x2) jumped from a continent to a dot in six.
  const zoomBy = (steps) => ctx.map?.flyTo({ zoom: ctx.map.getZoom() + steps * 0.5, duration: 0.45 });
  const faceNorth = () => ctx.map?.flyTo({ bearing: 0, duration: 0.8 });
  const TILTED = 60;
  const toggleTilt = () => ctx.map?.flyTo({ pitch: ctx.map.getPitch() > 5 ? 0 : TILTED, duration: 0.8 });
  elements.btnZoomIn.addEventListener('click', () => zoomBy(1));
  elements.btnZoomOut.addEventListener('click', () => zoomBy(-1));
  elements.btnResetNorth.addEventListener('click', faceNorth);
  byId('compass-3d').addEventListener('click', faceNorth);
  const tiltBtn = byId('btn-tilt');
  tiltBtn.addEventListener('click', toggleTilt);

  // ---- places ----
  const run = async (fn) => {
    say('Working...', 15000);
    try {
      say((await fn?.()) ?? 'The globe is not ready yet');
    } catch (e) {
      say('Could not do that from here');
    }
  };
  elements.btnLand.addEventListener('click', () => run(ctx.landOnSurface));
  elements.btnSunEvent.addEventListener('click', () => run(ctx.flyToSunEvent));
  elements.btnAurora.addEventListener('click', () => run(ctx.flyToAurora));
  elements.btnSunFly.addEventListener('click', () => say(ctx.flyToSun?.() ? 'Flying to the Sun...' : 'The Sun is not ready yet'));
  elements.btnEarthHome.addEventListener('click', () => say(ctx.flyToEarth?.() ? 'Back to the Earth...' : 'Not ready yet'));
  // "Back to the Earth" only while the camera belongs to the Moon or the Sun.
  const followAnchor = () => {
    if (!ctx.anchors) return setTimeout(followAnchor, 500); // the globe may not be up yet
    // Away from the Earth, the panel and toolbar keep only what applies to the Moon or the Sun.
    if (!document.getElementById('away-style')) {
      const style = document.createElement('style');
      style.id = 'away-style';
      style.textContent = [
        '.away-from-earth [data-earth-only] { display: none !important; }',
        '.on-sun #btn-moon-marker, .on-sun #btn-earth-moon { display: none !important; }',
        '.map-hud__btn:disabled { opacity: .35; pointer-events: none; cursor: default; }'
      ].join('\n');
      document.head.append(style);
    }
    const sync = () => {
      const a = ctx.anchors;
      const settledAway = a.current !== 'earth' && !a.flying;
      const target = a.target ?? a.current;
      elements.btnEarthHome.hidden = !(a.current !== 'earth' || a.flying);
      document.documentElement.classList.toggle('away-from-earth', settledAway);
      document.documentElement.classList.toggle('on-sun', target === 'sun');
      // The button for where you are (or are heading) cannot be pressed again.
      elements.btnSunFly.disabled = target === 'sun';
      elements.btnMoon.disabled = target === 'moon';
      elements.btnEarthHome.disabled = target === 'earth';
      // On the Moon, "find the Moon" and "show the Moon" become "find the Earth" and "show the Earth".
      const onMoon = a.current === 'moon' && !a.flying;
      if (onMoon !== onMoonMode) {
        onMoonMode = onMoon;
        const find = elements.btnMoonMarker;
        const show = elements.btnEarthMoon;
        find.innerHTML = onMoon ? FIND_EARTH : ICONS['btn-moon-marker'];
        show.innerHTML = onMoon ? SHOW_EARTH : ICONS['btn-earth-moon'];
        const findText = onMoon ? 'Turn to face the Earth' : find.classList.contains('is-active') ? 'Stop pointing at the Moon' : 'Point out where the Moon is';
        find.dataset.tip = findText;
        find.setAttribute('aria-label', findText);
        const showText = onMoon ? 'See the Earth above the lunar horizon' : 'See the Earth and the Moon together';
        show.dataset.tip = showText;
        show.setAttribute('aria-label', showText);
      }
    };
    ctx.anchors.onChange(sync);
    sync();
  };
  let onMoonMode = false;
  followAnchor();
  elements.btnMoon.addEventListener('click', () =>
    say(ctx.locateMoon?.() ? 'Flying to the Moon...' : 'The Moon is not ready yet')
  );
  elements.btnEarthMoon.addEventListener('click', () => {
    if (onMoonMode) return say(ctx.showEarthFromMoon?.() ? 'The Earth above the lunar horizon' : 'Not ready yet');
    say(ctx.showEarthMoon?.() ? 'Earth with the Moon in view' : 'The Moon is not ready yet');
  });
  elements.btnMoonMarker.addEventListener('click', () => {
    if (onMoonMode) return say(ctx.faceEarth?.() ? 'Turning to the Earth...' : 'Not ready yet');
    const on = ctx.toggleMoonMarker?.() ?? false;
    elements.btnMoonMarker.classList.toggle('is-active', on);
    elements.btnMoonMarker.setAttribute('aria-pressed', String(on));
    elements.btnMoonMarker.dataset.tip = on ? 'Stop pointing at the Moon' : 'Point out where the Moon is';
  });

  // ---- picture ----
  const PICTURE_SIZES = [
    [0, 'Screen', 'What you see, saved at once.'],
    [2560, '1440p', '2560 px on the long side. A couple of seconds.'],
    [3840, '4K', '3840 px on the long side. Takes a few seconds.'],
    [7680, '8K', '7680 px on the long side, for prints. Slower and heavy on the graphics card.']
  ];
  const pictureMenu = byId('picture-menu');
  pictureMenu.innerHTML = PICTURE_SIZES.map(
    ([size, name, text]) => `<button type="button" class="mode-item" role="menuitem" data-size="${size}"><span><strong>${name}</strong><small>${text}</small></span></button>`
  ).join('') +
    `<label class="mode-menu__row">
      <span><strong>Sharper map</strong><small>For 1440p, 4K and 8K: load closer-range satellite photos. More detail, but colours can differ from the screen.</small></span>
      <sl-switch id="sharp-map"></sl-switch>
    </label>`;
  const openPictures = (open) => {
    pictureMenu.hidden = !open;
    elements.btnCapture.setAttribute('aria-expanded', String(open));
  };
  elements.btnCapture.addEventListener('click', () => openPictures(pictureMenu.hidden));
  document.addEventListener('pointerdown', (e) => {
    if (!pictureMenu.hidden && !pictureMenu.contains(e.target) && !elements.btnCapture.contains(e.target)) openPictures(false);
  });
  pictureMenu.addEventListener('click', async (e) => {
    const item = e.target.closest('[data-size]');
    if (!item || !ctx.capture) return;
    openPictures(false);
    const size = Number(item.dataset.size);
    elements.btnCapture.disabled = true;
    say(size ? 'Preparing a large picture. Hold still...' : 'Saving...', 45000);
    try {
      const { blob, width, height } = await ctx.capture(size, size > 0 && byId('sharp-map').checked);
      const link = document.createElement('a');
      link.download = `earth-twin-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${width}x${height}.png`;
      link.href = URL.createObjectURL(blob);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      say(`Saved ${width} x ${height} (${(blob.size / 1048576).toFixed(1)} MB) to your downloads`);
    } catch (err) {
      say(err.message.startsWith('The graphics') ? err.message : 'Could not save the picture');
    } finally {
      elements.btnCapture.disabled = false;
    }
  });

  // ---- fullscreen ----
  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => say('Fullscreen is not allowed here'));
  };
  elements.btnFullscreen.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    const on = !!document.fullscreenElement;
    elements.btnFullscreen.innerHTML = on ? ICONS.exitFullscreen : ICONS['btn-fullscreen'];
    elements.btnFullscreen.dataset.tip = on ? 'Leave fullscreen' : 'Fullscreen';
  });

  // ---- shortcuts ----
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTyping(e.target) || !ctx.map) return;
    if (e.key === 'Escape') {
      openMenu(false);
      openPictures(false);
    }
    else if (e.code === 'KeyN') faceNorth();
    else if (e.code === 'KeyT') toggleTilt();
    else if (e.code === 'KeyF') toggleFullscreen();
    else if (e.code === 'KeyV') {
      setMode(VIEW_MODES[(VIEW_MODES.indexOf(ctx.steering.mode) + 1) % VIEW_MODES.length]);
    } else if (e.key === '+' || e.key === '=') zoomBy(0.5);
    else if (e.key === '-') zoomBy(-0.5);
  });

  return {
    /** Called once the map exists. */
    follow() {
      let first = true;
      ctx.steering.onChange(({ mode, holdTilt: hold }) => {
        const name = `View mode: ${MODE_TEXT[mode][0]}${hold ? ', tilt held' : ''}`;
        modeBtn.innerHTML = ICONS[mode];
        modeBtn.dataset.tip = name;
        modeBtn.classList.toggle('is-active', mode !== 'auto' || hold);
        holdTilt.checked = hold;
        menu.querySelectorAll('[data-mode]').forEach((el) => {
          el.setAttribute('aria-checked', String(el.dataset.mode === mode));
        });
        if (!first) say(name, 2000);
        first = false;
      });
      const needle = byId('north-needle');
      let shownHeading = NaN;
      let shownTilt = null;
      ctx.map.on('render', () => {
        const heading = ctx.map.getBearing();
        if (!(Math.abs(heading - shownHeading) < 0.5)) {
          shownHeading = heading;
          needle.setAttribute('transform', `rotate(${(-heading).toFixed(1)} 12 12)`);
        }
        const tilted = ctx.map.getPitch() > 5;
        if (tilted !== shownTilt) {
          shownTilt = tilted;
          tiltBtn.innerHTML = tilted ? ICONS.topDown : ICONS.tilted;
          tiltBtn.dataset.tip = tilted ? 'Look straight down' : 'Tilt the view';
          tiltBtn.setAttribute('aria-label', tiltBtn.dataset.tip);
        }
      });
    }
  };
}
