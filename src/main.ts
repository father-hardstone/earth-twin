import 'cesium/Build/Cesium/Widgets/widgets.css';
import './styles.css';

import '@shoelace-style/shoelace/dist/themes/dark.css';
// Only the Shoelace components the app uses, bundled (no runtime loading from a CDN).
import '@shoelace-style/shoelace/dist/components/switch/switch.js';
import '@shoelace-style/shoelace/dist/components/range/range.js';
import '@shoelace-style/shoelace/dist/components/spinner/spinner.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import { registerIconLibrary } from '@shoelace-style/shoelace/dist/utilities/icon-library.js';

import { renderAppShell } from './app/shell';
// @ts-ignore
import { boot } from './app/boot.js';

// <sl-icon name="..."> uses the few Bootstrap icons copied into public/icons/.
registerIconLibrary('default', {
  resolver: (name) => `${import.meta.env.BASE_URL}icons/${name}.svg`,
  mutator: (svg) => {
    svg.setAttribute('fill', 'currentColor');
  }
});

renderAppShell();
void boot().catch((e) => {
  try {
    // Surface fatal init errors on-screen so a blank page isn't silent.
    const d = document.createElement('div');
    d.style.cssText =
      'position:fixed;top:12px;left:12px;right:12px;z-index:99999;background:#b00020;color:#fff;padding:12px 14px;border-radius:10px;font:12px/1.35 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;box-shadow:0 12px 30px rgba(0,0,0,.35)';
    const msg = (e && (e.stack || e.message)) ? String(e.stack || e.message) : String(e);
    d.textContent = `Boot failed: ${msg}`;
    document.body.appendChild(d);
  } catch {}
  console.error('Boot failed:', e);
});
