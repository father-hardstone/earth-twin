/**
 * Registers the tile-cache service worker (public/tile-cache-sw.js) and asks the browser to keep the
 * app's storage persistent, so cached tiles are not evicted under disk pressure.
 *
 * Returns helpers to inspect or clear the cache, or null when service workers are unavailable
 * (e.g. plain http on a non-localhost origin, or a private window).
 */
export async function registerTileCache() {
  if (!('serviceWorker' in navigator)) return null;
  let registration;
  try {
    registration = await navigator.serviceWorker.register('/tile-cache-sw.js', { scope: '/' });
  } catch (e) {
    console.warn('Tile cache unavailable:', e);
    return null;
  }

  // Persistent storage: the browser may grant it silently (installed app, bookmarks, engagement)
  // or refuse; either way nothing breaks.
  try {
    await navigator.storage?.persist?.();
  } catch (e) {}

  const ask = async (message) => {
    const worker = registration.active || (await navigator.serviceWorker.ready).active;
    if (!worker) return null;
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (e) => resolve(e.data);
      worker.postMessage(message, [channel.port2]);
      setTimeout(() => resolve(null), 4000);
    });
  };

  return {
    /** { entries, maxEntries, usageMB, quotaMB, persistent } */
    async stats() {
      const sw = await ask({ type: 'stats' });
      const est = (await navigator.storage?.estimate?.()) || {};
      return {
        entries: sw?.entries ?? null,
        maxEntries: sw?.maxEntries ?? null,
        usageMB: est.usage != null ? Math.round(est.usage / 1048576) : null,
        quotaMB: est.quota != null ? Math.round(est.quota / 1048576) : null,
        persistent: (await navigator.storage?.persisted?.()) ?? false
      };
    },
    async clear() {
      return ask({ type: 'clear' });
    }
  };
}
