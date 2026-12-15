import { OVERPASS_API_URLS } from '../config/endpoints.js';

/**
 * The one way to ask OpenStreetMap's public Overpass servers for something. They are free, run by volunteers, and ban
 * anyone who asks too much, so this is deliberately slow and polite:
 *
 *  - one request at a time for the whole app (trees and buildings share it), and for every open tab of it;
 *  - at least 10 seconds between requests, even when they all succeed;
 *  - after a refusal everyone waits, from a minute up to 20 minutes, doubling each time;
 *  - a server that says it has banned us is never asked again;
 *  - at most 150 requests a day (the public limit is about 10,000);
 *  - all of this survives reloading the page, which would otherwise start a fresh burst.
 *
 * Every area that does arrive is kept in the browser for a month by the callers, so a place is only asked for once.
 */
const GAP_MS = 10_000;
const FIRST_PAUSE_MS = 60_000;
const MAX_PAUSE_MS = 20 * 60_000;
const DAILY_LIMIT = 150;
const KEY = 'earth-twin-overpass';

const load = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY)) ?? {};
  } catch {
    return {};
  }
};
const save = (s) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {}
};

let busy = false;

const today = () => new Date().toISOString().slice(0, 10);

function canAsk(s) {
  const now = Date.now();
  if (busy || now < (s.pauseUntil ?? 0) || now - (s.lastAt ?? 0) < GAP_MS) return false;
  if (s.day === today() && (s.count ?? 0) >= DAILY_LIMIT) return false;
  // Another tab is asking right now.
  if (s.inFlightUntil && now < s.inFlightUntil) return false;
  return true;
}

/** Runs one query when it is its turn. Resolves with the JSON, or throws (callers retry much later). */
export async function overpass(query, timeoutMs = 90_000) {
  for (;;) {
    const s = load();
    const servers = OVERPASS_API_URLS.filter((u) => !(s.banned ?? []).includes(u));
    if (!servers.length) throw new Error('no OpenStreetMap server will answer');
    if (canAsk(s)) break;
    await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1000));
  }
  busy = true;
  const s = load();
  const servers = OVERPASS_API_URLS.filter((u) => !(s.banned ?? []).includes(u));
  const url = servers[(s.server ?? 0) % servers.length];
  if (s.day !== today()) {
    s.day = today();
    s.count = 0;
  }
  s.count = (s.count ?? 0) + 1;
  s.lastAt = Date.now();
  s.inFlightUntil = Date.now() + timeoutMs;
  save(s);
  try {
    const res = await fetch(url, {
      method: 'POST',
      body: new URLSearchParams({ data: query }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const text = await res.text();
    if (/banned/i.test(text)) {
      const t = load();
      t.banned = [...new Set([...(t.banned ?? []), url])];
      save(t);
      throw new Error(`${new URL(url).host} has banned this connection`);
    }
    if (!res.ok) throw new Error(`server busy (${res.status})`);
    const json = JSON.parse(text); // a refusal can come as a web page: that throws here too
    if (json.error || /error|timed out|out of memory|rate_limited/i.test(json.remark ?? '')) throw new Error(json.error || json.remark);
    const t = load();
    t.failures = 0;
    t.lastAt = Date.now();
    t.inFlightUntil = 0;
    save(t);
    return json;
  } catch (e) {
    const t = load();
    t.failures = (t.failures ?? 0) + 1;
    t.server = (t.server ?? 0) + 1; // the next one asked is another server
    t.pauseUntil = Date.now() + Math.min(MAX_PAUSE_MS, FIRST_PAUSE_MS * 2 ** Math.min(t.failures - 1, 6));
    t.lastAt = Date.now();
    t.inFlightUntil = 0;
    save(t);
    throw e;
  } finally {
    busy = false;
  }
}
