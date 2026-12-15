/**
 * One hover hint for every button: its data-tip, else its title, else its aria-label. data-key adds a shortcut.
 * Works for buttons added later too, since it listens on the document.
 */
const DELAY_MS = 350;
const GAP = 8;

export function initTooltips() {
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);

  let target = null;
  let timer = 0;
  let lastHidden = -Infinity;

  const hide = () => {
    window.clearTimeout(timer);
    if (tip.classList.contains('is-on')) lastHidden = performance.now();
    tip.classList.remove('is-on');
    target = null;
  };

  const show = () => {
    if (!target?.isConnected) return hide();
    tip.textContent = target.dataset.tip || target.getAttribute('aria-label');
    if (target.dataset.key) {
      const key = document.createElement('kbd');
      key.textContent = target.dataset.key;
      tip.append(key);
    }
    const b = target.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    // Beside things at the right edge, otherwise below; above when there is no room below.
    const beside = target.dataset.tipSide === 'left';
    let x = beside ? b.left - t.width - GAP : b.left + b.width / 2 - t.width / 2;
    let y = beside ? b.top + b.height / 2 - t.height / 2 : b.bottom + GAP;
    if (y + t.height > window.innerHeight - 4) y = b.top - t.height - GAP;
    x = Math.max(6, Math.min(window.innerWidth - t.width - 6, x));
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(Math.max(4, y))}px)`;
    tip.classList.add('is-on');
  };

  const aim = (el, now) => {
    const found = el?.closest?.('button, [data-tip]') ?? null;
    if (found === target) return;
    hide();
    if (!found) return;
    // The browser's own tooltip would show on top of ours.
    if (found.title) {
      found.dataset.tip ||= found.title;
      if (!found.getAttribute('aria-label') && !found.textContent.trim()) found.setAttribute('aria-label', found.title);
      found.removeAttribute('title');
    }
    if (!found.dataset.tip && !found.getAttribute('aria-label')) return;
    target = found;
    // Moving along a row of buttons: no waiting for the next one.
    timer = window.setTimeout(show, now || performance.now() - lastHidden < 250 ? 0 : DELAY_MS);
  };

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'mouse') aim(e.target, false);
  });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('focusin', (e) => {
    if (e.target.matches?.(':focus-visible')) aim(e.target, true);
  });
  document.addEventListener('focusout', hide);
  document.documentElement.addEventListener('pointerleave', hide);
}
