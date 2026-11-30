import fs from 'node:fs';

import type { CDPSession, Locator, Page } from '@playwright/test';

import { SLOWMO } from './timeline';

/**
 * The camera: the three things Playwright won't give you.
 *
 *  - A cursor. Playwright dispatches synthetic events and never moves the real pointer,
 *    so a raw recording shows buttons clicking themselves. We draw one: a pointing finger
 *    with a tap (the default), an arrow, or a dot (DEMO_CURSOR or the `cursor` option).
 *  - A zoom. We scale the page in the DOM rather than cropping the video in post, so
 *    text stays sharp at any zoom level.
 *  - A narrator. Coach-mark captions, so the viewer knows what they're looking at.
 *
 * The cursor, caption and spotlight live on <html>, outside the element we scale.
 * Otherwise the zoom would drag them along with the page.
 *
 * The layers survive navigation: the page keeps their state in window.name, and an init
 * script mounts them again before the next document paints (cursor where it was, role badge,
 * a scene card that covers the load). Every helper also re-mounts them if that failed.
 *
 * Story context (each one has a switch, default on):
 *  - Address bar (DEMO_ADDRESS_BAR): a slim fake browser URL bar at the top with the real current
 *    path (`addressText`); the page is pushed down below it.
 *  - Role badge (DEMO_ROLE_BADGE): `setRole`, a small pill in a corner, e.g. "Tenant · not logged in".
 *  - Scene cards (DEMO_SCENE_CARDS): `sceneCard`, a full-screen title card at a change of app or person.
 *  - Scan scene (DEMO_SCAN_SCENE): `scanScene`, a phone camera scanning a printed QR label.
 *
 * Time: every duration here is in output (video) time. With slow-motion capture
 * (DEMO_SLOWMO=S, see timeline.ts) the waits on this side are S times longer and the page's
 * animations run at 1/S speed (CDP Animation.setPlaybackRate), so the recording is S times
 * slower than the video. Use `wait()` instead of page.waitForTimeout() in specs.
 */

const STAGE = '__demo';
const EASE = 'cubic-bezier(.22,.61,.36,1)';
const ZOOM_MS = 850;

export type CursorStyle = 'finger' | 'arrow' | 'dot';

export interface CameraOptions {
  /** Brand colour for the cursor, spotlight and key terms. */
  accent?: string;
  /** Caption font. Use your product's onboarding font so captions feel native. */
  font?: string;
  /**
   * The element to zoom. `body` works for most apps. If your app shell carries its own
   * transform (some responsive layouts do), the framework may overwrite ours on the next
   * render, so stay on `body`.
   */
  root?: string;
  /**
   * Where the caption sits, centred. 'auto' (default): bottom on wide viewports (>= 900 CSS px,
   * where the app's header and sidebar live at the top and left), top on phones (where the
   * bottom has the keyboard and the action buttons). Whatever the edge, a caption that would
   * cover the element the camera is on (the last glide or zoom target) moves to the other edge.
   */
  captionPosition?: 'auto' | 'bottom' | 'top';
  /** Cursor look. Default: DEMO_CURSOR, else 'finger'. */
  cursor?: CursorStyle;
  /** Fake browser address bar at the top. Default: DEMO_ADDRESS_BAR (on unless '0'). */
  addressBar?: boolean;
  /** Host the address bar shows instead of the real one (e.g. 'example.app'). Default: DEMO_ADDRESS_HOST. */
  addressHost?: string;
  /** `setRole` shows a badge. Default: DEMO_ROLE_BADGE (on unless '0'). */
  roleBadge?: boolean;
  /** `sceneCard` shows a card. Default: DEMO_SCENE_CARDS (on unless '0'). */
  sceneCards?: boolean;
  /** `scanScene` plays. Default: DEMO_SCAN_SCENE (on unless '0'). */
  scanScene?: boolean;
}

const envOn = (k: string) => process.env[k] !== '0' && process.env[k] !== 'false';
/** Height of the fake address bar, CSS px. */
export const BAR_HEIGHT = 40;

/**
 * The address bar text for a URL: host (or `host`) + path, every path segment longer than 12
 * characters cut to 4 + '…' (tokens), '?…' for a query. Non-http(s) URLs give ''. The page
 * computes the same text (see `layers`); assert the bar with this function.
 */
export function addressText(href: string, host = ''): string {
  let u: URL;
  try { u = new URL(href); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  const p = u.pathname.split('/').map(x => (x.length > 12 ? `${x.slice(0, 4)}…` : x)).join('/');
  return (host || u.host) + (p === '/' ? '' : p) + (u.search ? '?…' : '');
}

type Box = { x: number; y: number; width: number; height: number };
interface PageState {
  opts: Required<CameraOptions>; x: number; y: number; cdp?: CDPSession;
  /** Top band the address bar takes (0 without it), CSS px. */
  inset: number;
  /** The role badge's inner HTML (null: none). */
  role?: string | null;
  /** What the camera is on (viewport px): the caption keeps clear of it. */
  focus?: Box;
  /** The caption's current edge. */
  edge?: 'top' | 'bottom';
}
const STATE = new WeakMap<Page, PageState>();

/** A CSS selector or a Playwright locator (getByRole, getByLabel, ...). The first match is used. */
export type Target = string | Locator;
const locate = (page: Page, t: Target): Locator => (typeof t === 'string' ? page.locator(t) : t).first();
const describe = (t: Target): string => (typeof t === 'string' ? t : t.toString());

/** A pause in output time: S times longer on the wall clock while slow-motion capture is on. */
export async function wait(page: Page, ms: number): Promise<void> {
  await page.waitForTimeout(Math.round(ms * SLOWMO));
}

// White hand with a dark outline. The outline is the union of the shapes: draw them all dark
// with a stroke, then all white without one, so no seams show where the shapes overlap.
const HAND_SHAPES = `
  <rect x="9" y="1.5" width="6.2" height="20" rx="3.1"/>
  <rect x="15" y="10.5" width="5.6" height="11" rx="2.8"/>
  <rect x="20.4" y="12" width="5.2" height="10" rx="2.6"/>
  <rect x="25.4" y="14" width="4.6" height="9" rx="2.3"/>
  <path d="M9 18H30V26C30 32.5 26.5 36 21 36H17C13.5 36 11.5 34.5 9.8 32L3.6 23.4C2.7 22.1 3 20.3 4.3 19.5C5.6 18.7 7.3 19 8.2 20.2L9 21.3Z"/>`;
const CURSORS: Record<CursorStyle, { html: string; w: number; h: number; tipX: number; tipY: number }> = {
  finger: {
    w: 32, h: 38, tipX: 12.1, tipY: 1.5,
    html: `<svg viewBox="0 0 32 38" width="32" height="38" xmlns="http://www.w3.org/2000/svg">
      <g fill="#17171c" stroke="#17171c" stroke-width="2.4" stroke-linejoin="round">${HAND_SHAPES}</g>
      <g fill="#fff">${HAND_SHAPES}</g>
      <path d="M15.1 15.5V20.5M20.5 16.5V21M25.5 17.5V21.5" stroke="#8b8b96" stroke-width=".9" stroke-linecap="round" fill="none"/>
    </svg>`,
  },
  arrow: {
    w: 24, h: 30, tipX: 3, tipY: 2,
    html: `<svg viewBox="0 0 24 30" width="24" height="30" xmlns="http://www.w3.org/2000/svg">
      <path d="M3 2V24.5L8.6 19L12.4 27.6L16.2 26L12.5 17.6H20Z" fill="#fff" stroke="#17171c" stroke-width="1.8" stroke-linejoin="round"/>
    </svg>`,
  },
  dot: { w: 26, h: 26, tipX: 13, tipY: 13, html: '<div class="__dot"></div>' },
};

/** Where a top caption sits: under the address bar, or 44 px from the top. */
const capTop = (inset: number) => (inset ? inset + 14 : 44);

function css(o: Required<CameraOptions>, inset: number): string {
  const c = CURSORS[o.cursor];
  return `
    :root { --demo-accent: ${o.accent}; --demo-inset: ${inset}px; }
    /* The address bar takes the top band: the page starts below it, and the app's own
     * fixed/sticky top-0 layers (headers, modal backdrops) are moved below it too. */
    html.${STAGE}-inset { padding-top: var(--demo-inset) !important; scroll-padding-top: var(--demo-inset); box-sizing: border-box; }
    [data-demo-inset] { top: var(--demo-inset) !important; }
    #${STAGE}-bar {
      position: fixed; top: 0; left: 0; right: 0; height: var(--demo-inset); z-index: 2147483644;
      box-sizing: border-box; padding: 5px 10px; display: flex; align-items: center; justify-content: center;
      background: #F3F3F6; border-bottom: 1px solid #DDDDE3; pointer-events: none;
      font-family: -apple-system, 'SF Pro Text', ${o.font};
    }
    #${STAGE}-bar .__field {
      flex: 1; max-width: 720px; height: 100%; box-sizing: border-box; padding: 0 12px; border-radius: 10px;
      background: #E4E4EA; display: flex; align-items: center; justify-content: center; gap: 6px;
      color: #1C1C22; font-size: 14px; font-weight: 500; letter-spacing: .01em; white-space: nowrap; overflow: hidden;
    }
    #${STAGE}-bar .__url { overflow: hidden; text-overflow: ellipsis; }
    #${STAGE}-bar svg { flex: none; }
    #${STAGE}-badge {
      position: fixed; z-index: 2147483647; pointer-events: none; display: flex; align-items: center; gap: 7px;
      padding: 6px 12px 6px 9px; border-radius: 999px; background: rgba(22,22,32,.88); color: #fff;
      font: 500 12.5px/1.25 ${o.font}; white-space: nowrap;
      box-shadow: 0 6px 18px rgba(20,16,40,.28); opacity: 0; transition: opacity .3s ease;
    }
    #${STAGE}-badge.__on { opacity: 1; }
    #${STAGE}-badge.__hid { opacity: 0; }
    #${STAGE}-badge b { font-weight: 750; }
    /* Compact form: only the dot, when no corner has room for the whole pill. */
    #${STAGE}-badge.__mini { padding: 0; width: 24px; height: 24px; gap: 0; justify-content: center; }
    #${STAGE}-badge.__mini > span:not(.__dot) { display: none; }
    #${STAGE}-badge .__dot { width: 8px; height: 8px; border-radius: 50%; background: var(--demo-accent); box-shadow: 0 0 0 2px rgba(255,255,255,.92); }
    #${STAGE}-badge.__tl { top: calc(var(--demo-inset) + 10px); left: 10px; }
    #${STAGE}-badge.__tr { top: calc(var(--demo-inset) + 10px); right: 10px; }
    #${STAGE}-badge.__bl { bottom: 14px; left: 10px; }
    #${STAGE}-badge.__br { bottom: 14px; right: 10px; }
    @media (min-width: 1200px) {
      #${STAGE}-badge { font-size: 16px; padding: 8px 16px 8px 12px; }
      #${STAGE}-badge.__bl, #${STAGE}-badge.__br { bottom: 20px; }
    }
    #${STAGE}-card {
      position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; box-sizing: border-box; padding: 32px;
      display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center;
      color: #fff; font-family: ${o.font};
      background:
        radial-gradient(120% 70% at 50% 28%, color-mix(in srgb, var(--demo-accent) 78%, #fff) 0%, transparent 62%),
        linear-gradient(165deg, var(--demo-accent) 0%, color-mix(in srgb, var(--demo-accent) 55%, #000) 100%);
      opacity: 0; transition: opacity .45s ease;
    }
    #${STAGE}-card.__on { opacity: 1; }
    #${STAGE}-card .__in { display: flex; flex-direction: column; align-items: center; transform: translateY(14px); transition: transform .7s cubic-bezier(.22,.61,.36,1); }
    #${STAGE}-card.__on .__in { transform: none; }
    #${STAGE}-card .__icon {
      width: 72px; height: 72px; border-radius: 22px; margin-bottom: 28px; display: grid; place-items: center;
      background: rgba(255,255,255,.14); border: 1.5px solid rgba(255,255,255,.34);
    }
    #${STAGE}-card .__kicker { margin-bottom: 14px; font-size: 12px; font-weight: 700; letter-spacing: .16em; text-transform: uppercase; opacity: .78; }
    #${STAGE}-card .__head { font-size: 34px; font-weight: 760; line-height: 1.15; letter-spacing: -.01em; }
    #${STAGE}-card .__sub { margin-top: 16px; max-width: 340px; font-size: 18px; line-height: 1.45; opacity: .9; }
    @media (min-width: 1200px) {
      #${STAGE}-card .__head { font-size: 60px; }
      #${STAGE}-card .__sub { font-size: 28px; max-width: 900px; margin-top: 22px; }
      #${STAGE}-card .__icon { transform: scale(1.4); margin-bottom: 44px; }
    }
    #${STAGE}-scan { position: fixed; inset: 0; z-index: 2147483645; overflow: hidden; background: #0B0D12; opacity: 0; transition: opacity .45s ease; font-family: ${o.font}; }
    #${STAGE}-scan.__on { opacity: 1; }
    #${STAGE}-scan .__world { position: absolute; inset: 0; transform: scale(.82) translateY(30px); filter: blur(2px); }
    #${STAGE}-scan .__world.__go { animation: ${STAGE}-approach 2.6s cubic-bezier(.3,.6,.3,1) both; }
    @keyframes ${STAGE}-approach { from { transform: scale(.82) translateY(30px); filter: blur(2px); } to { transform: none; filter: none; } }
    #${STAGE}-scan .__surface { position: absolute; inset: 0; }
    #${STAGE}-scan .__wrap { position: absolute; left: 50%; top: 47%; width: 78%; transform: translate(-50%, -50%) rotate(-2.5deg); }
    #${STAGE}-scan .__sticker { border-radius: 6px; overflow: hidden; background: #fff; box-shadow: 0 14px 34px rgba(0,0,0,.42), 0 0 0 1px rgba(0,0,0,.1); }
    #${STAGE}-scan .__sticker img { display: block; width: 100%; }
    #${STAGE}-scan .__vf { position: absolute; transition: left .9s cubic-bezier(.4,0,.2,1), top .9s cubic-bezier(.4,0,.2,1), width .9s cubic-bezier(.4,0,.2,1), height .9s cubic-bezier(.4,0,.2,1); }
    #${STAGE}-scan .__vf i { position: absolute; width: 28px; height: 28px; border: 0 solid rgba(255,255,255,.95); transition: border-color .3s; }
    #${STAGE}-scan .__vf i:nth-child(1) { left: 0; top: 0; border-left-width: 4px; border-top-width: 4px; border-top-left-radius: 10px; }
    #${STAGE}-scan .__vf i:nth-child(2) { right: 0; top: 0; border-right-width: 4px; border-top-width: 4px; border-top-right-radius: 10px; }
    #${STAGE}-scan .__vf i:nth-child(3) { left: 0; bottom: 0; border-left-width: 4px; border-bottom-width: 4px; border-bottom-left-radius: 10px; }
    #${STAGE}-scan .__vf i:nth-child(4) { right: 0; bottom: 0; border-right-width: 4px; border-bottom-width: 4px; border-bottom-right-radius: 10px; }
    #${STAGE}-scan .__vf.__lock i { border-color: #FFD60A; }
    #${STAGE}-scan .__line {
      position: absolute; left: 4%; right: 4%; top: 0; height: 3px; border-radius: 2px; opacity: 0;
      background: linear-gradient(90deg, transparent, #FFD60A, transparent); box-shadow: 0 0 14px #FFD60A;
    }
    #${STAGE}-scan .__vf.__sweep .__line { animation: ${STAGE}-sweep 1.1s ease-in-out 2 alternate; }
    @keyframes ${STAGE}-sweep { 0% { top: 4%; opacity: .95; } 100% { top: 94%; opacity: .95; } }
    #${STAGE}-scan .__hint {
      position: absolute; left: 50%; top: 104px; transform: translateX(-50%); padding: 7px 14px; border-radius: 999px;
      background: rgba(0,0,0,.55); color: #fff; font-size: 14px; font-weight: 500; white-space: nowrap;
    }
    #${STAGE}-scan .__chip {
      position: absolute; left: 50%; bottom: 150px; transform: translate(-50%, 24px); opacity: 0;
      transition: opacity .4s ease, transform .5s cubic-bezier(.22,.61,.36,1);
      display: flex; align-items: center; gap: 12px; box-sizing: border-box; width: min(380px, calc(100vw - 40px));
      padding: 12px 12px 12px 16px; border-radius: 18px; background: rgba(255,255,255,.96); color: #14141F;
      box-shadow: 0 16px 40px rgba(0,0,0,.4);
    }
    #${STAGE}-scan .__chip.__on { opacity: 1; transform: translate(-50%, 0); }
    #${STAGE}-scan .__chip .__k { display: block; font-size: 12px; font-weight: 600; color: #6B6B78; }
    #${STAGE}-scan .__chip .__u { display: block; margin-top: 2px; font-size: 15.5px; font-weight: 650; color: var(--demo-accent); word-break: break-all; }
    #${STAGE}-scan .__chip .__open { margin-left: auto; flex: none; padding: 9px 16px; border-radius: 999px; background: var(--demo-accent); color: #fff; font-size: 14.5px; font-weight: 700; }
    #${STAGE}-cursor {
      position: fixed; top: 0; left: 0; z-index: 2147483647; width: 0; height: 0;
      pointer-events: none; transition: opacity .3s ease; will-change: transform;
    }
    #${STAGE}-cursor.__away { opacity: 0; }
    #${STAGE}-cursor .__hand {
      position: absolute; left: ${-c.tipX}px; top: ${-c.tipY}px; width: ${c.w}px; height: ${c.h}px;
      transform-origin: ${c.tipX}px ${c.tipY}px;
      filter: drop-shadow(0 1.5px 2.5px rgba(17,17,20,.35));
    }
    #${STAGE}-cursor .__hand svg { display: block; }
    #${STAGE}-cursor .__dot {
      width: 26px; height: 26px; box-sizing: border-box; border-radius: 50%;
      background: color-mix(in srgb, var(--demo-accent) 30%, transparent);
      border: 2.5px solid var(--demo-accent);
    }
    /* The tap: the finger presses in toward its tip, and a ring spreads from the tip. */
    #${STAGE}-cursor .__ripple {
      position: absolute; left: -24px; top: -24px; width: 48px; height: 48px; box-sizing: border-box;
      border-radius: 50%; opacity: 0;
      /* White ring inside an accent ring: reads on light pages and on accent-coloured buttons. */
      border: 2px solid rgba(255,255,255,.95);
      box-shadow: 0 0 0 2px var(--demo-accent), 0 2px 10px rgba(17,17,20,.25);
      background: color-mix(in srgb, var(--demo-accent) 22%, transparent);
    }
    #${STAGE}-cursor.__tap .__hand { animation: ${STAGE}-press .42s cubic-bezier(.3,.7,.4,1); }
    #${STAGE}-cursor.__tap .__ripple { animation: ${STAGE}-ripple .6s cubic-bezier(.2,.7,.3,1); }
    @keyframes ${STAGE}-press {
      0% { transform: scale(1); } 35% { transform: scale(.84); } 100% { transform: scale(1); }
    }
    @keyframes ${STAGE}-ripple {
      0% { opacity: .9; transform: scale(.15); } 100% { opacity: 0; transform: scale(1.25); }
    }
    #${STAGE}-cap {
      position: fixed; left: 50%; z-index: 2147483647;
      transform: translate(-50%, 14px);
      box-sizing: border-box; width: max-content; max-width: min(460px, calc(100vw - 32px));
      padding: 18px 20px;
      border-radius: 14px; pointer-events: none; text-align: left;
      background: #fff; color: #14141F; border: 1px solid #E6E4EF;
      box-shadow: 0 18px 44px rgba(20,16,40,.24);
      font-family: ${o.font};
      opacity: 0; transition: opacity .35s ease, transform .35s ease;
    }
    #${STAGE}-cap.__top { top: ${capTop(inset)}px; }
    #${STAGE}-cap.__bottom { bottom: 44px; }
    #${STAGE}-cap.__on { opacity: 1; transform: translate(-50%, 0); }
    /* Desktop: a wider, larger caption, read from across a room or in a shrunk-down embed. */
    @media (min-width: 1200px) {
      #${STAGE}-cap { max-width: 760px; padding: 22px 30px; border-radius: 18px; }
      #${STAGE}-cap.__bottom { bottom: 48px; }
      #${STAGE}-cap .__eyebrow { font-size: 13px; margin-bottom: 8px; }
      #${STAGE}-cap .__title { font-size: 25px; }
      #${STAGE}-cap .__note { font-size: 18.5px; margin-top: 7px; }
    }
    #${STAGE}-cap .__eyebrow {
      display: block; margin-bottom: 7px; color: var(--demo-accent);
      font-size: 10.5px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase;
    }
    #${STAGE}-cap .__title { display: block; font-size: 17px; font-weight: 750; line-height: 1.3; }
    #${STAGE}-cap .__note { display: block; margin-top: 6px; font-size: 15px; line-height: 1.6; color: #3A3A47; }
    #${STAGE}-cap b {
      color: var(--demo-accent); font-weight: 750; text-decoration: underline;
      text-decoration-color: color-mix(in srgb, var(--demo-accent) 35%, transparent);
      text-decoration-thickness: 2px; text-underline-offset: 3px;
    }
    #${STAGE}-spot {
      position: fixed; z-index: 2147483646; pointer-events: none; border-radius: 12px;
      border: 2px solid var(--demo-accent);
      box-shadow: 0 0 0 9999px rgba(17,17,20,.45);
      opacity: 0; transition: opacity .4s ease, all .5s cubic-bezier(.4,0,.2,1);
    }
    #${STAGE}-spot.__on { opacity: 1; }
    /* No permanent will-change/transform on the root: either one makes it the containing
     * block of position:fixed children, so app modals and sheets would land in the wrong place. */
    .${STAGE}-zooming { transition: transform ${ZOOM_MS}ms cubic-bezier(.4,0,.2,1); }
  `;
}

/** Slow the page's animations, CSS transitions and our own by S (slow-motion capture). */
async function applySlowmo(page: Page, s: PageState): Promise<void> {
  if (SLOWMO === 1) return;
  if (!s.cdp) {
    s.cdp = await page.context().newCDPSession(page);
    await s.cdp.send('Animation.enable');
  }
  await s.cdp.send('Animation.setPlaybackRate', { playbackRate: 1 / SLOWMO });
}

interface LayerCfg {
  stage: string; style: string; hand: string; bar: boolean; host: string;
  x: number; y: number; edge: 'top' | 'bottom';
  /** Top band the address bar takes, CSS px. */
  inset: number;
  badge: { html: string; corner: string; mini?: boolean } | null;
  card: string | null;
  /** Init script: take the state the previous document saved in window.name (or do nothing). */
  fromName: boolean;
}

/**
 * Mount the missing layers on <html> (runs in the page, self-contained). As an init script it
 * waits for <html>, so the layers are there at the first paint of a new document. Once per
 * document it starts the address bar updater, the fixed-header mover and the pagehide saver.
 */
function layers(cfg: LayerCfg): void {
  const go = () => {
    const d = document, root = d.documentElement, w = window as any, st = cfg.stage;
    if (cfg.fromName) {
      if (typeof window.name !== 'string' || !window.name.startsWith(`${st}:`)) return;
      try { Object.assign(cfg, JSON.parse(window.name.slice(st.length + 1))); } catch { return; }
      window.name = '';
    }
    if (!d.getElementById(`${st}-style`)) {
      const tag = d.createElement('style');
      tag.id = `${st}-style`;
      tag.textContent = cfg.style;
      (d.head ?? root).appendChild(tag);
    }
    if (cfg.bar) root.classList.add(`${st}-inset`);
    const make = (id: string) => {
      if (d.getElementById(`${st}-${id}`)) return null;
      const el = d.createElement('div');
      el.id = `${st}-${id}`;
      root.appendChild(el);
      return el;
    };
    const bar = cfg.bar ? make('bar') : null;
    if (bar) {
      bar.innerHTML = '<div class="__field"><svg width="11" height="13" viewBox="0 0 11 13" aria-hidden="true">'
        + '<rect x=".75" y="5.5" width="9.5" height="7" rx="1.6" fill="#5F5F6B"/>'
        + '<path d="M2.9 5.6V3.9a2.6 2.6 0 0 1 5.2 0v1.7" fill="none" stroke="#5F5F6B" stroke-width="1.4"/></svg>'
        + '<span class="__url"></span></div>';
    }
    make('spot');
    const cap = make('cap');
    if (cap) cap.classList.add(cfg.edge === 'top' ? '__top' : '__bottom');
    const badge = make('badge');
    if (badge) {
      badge.className = `__${cfg.badge?.corner ?? 'bl'}`;
      if (cfg.badge) { badge.innerHTML = cfg.badge.html; badge.classList.add('__on'); if (cfg.badge.mini) badge.classList.add('__mini'); }
    }
    const cursor = make('cursor');
    if (cursor) {
      cursor.innerHTML = `<div class="__ripple"></div><div class="__hand">${cfg.hand}</div>`;
      cursor.style.transform = `translate(${cfg.x}px, ${cfg.y}px)`;
    }
    const card = make('card');
    if (card && cfg.card) { // a scene card covered the navigation: it stays up, no fade
      card.style.transition = 'none';
      card.innerHTML = cfg.card;
      card.classList.add('__on');
      void card.offsetWidth;
      card.style.transition = '';
    }
    if (w.__demoBoot) return;
    w.__demoBoot = true;
    const ours = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest(`[id^="${st}-"]`);

    // Where a rect of the page lands when the running zoom or caret pan ends: the zoom root's
    // dataset holds the target transform, getComputedStyle the animated one (origin 0 0).
    const finalMap = (el: Element) => {
      const app = d.querySelector('[data-demo-zoom]') as HTMLElement | null;
      if (!app || !app.contains(el)) return (q: DOMRect) => ({ x: q.left, y: q.top, width: q.width, height: q.height });
      const r = app.getBoundingClientRect();
      const mt = getComputedStyle(app).transform.match(/matrix\(([^)]+)\)/);
      const [a, , , dd, e, f] = mt ? mt[1].split(',').map(Number) : [1, 0, 0, 1, 0, 0];
      const s = Number(app.dataset.demoS ?? 1), tx = Number(app.dataset.demoTx ?? 0), ty = Number(app.dataset.demoTy ?? 0);
      const L = r.left - e, T = r.top - f;
      return (q: DOMRect) => ({
        x: L + tx + s * (q.left - r.left) / a, y: T + ty + s * (q.top - r.top) / dd,
        width: q.width * s / a, height: q.height * s / dd,
      });
    };
    type R = { x: number; y: number; width: number; height: number };
    // The page titles on screen (h1, h2, role=heading level 1-2), where they will be after a running zoom.
    w.__demoHeadings = (): (R & { main: boolean })[] => {
      const vh = innerHeight, out: (R & { main: boolean })[] = [];
      for (const h of Array.from(d.querySelectorAll('h1, h2, [role="heading"][aria-level="1"], [role="heading"][aria-level="2"]'))) {
        if (ours(h) || !(h.textContent ?? '').trim()) continue;
        if ((h as any).checkVisibility && !(h as any).checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        const q = finalMap(h)(h.getBoundingClientRect());
        if (q.width < 1 || q.height < 1 || q.y + q.height <= cfg.inset || q.y >= vh || q.x + q.width <= 0 || q.x >= innerWidth) continue;
        out.push({ ...q, main: h.tagName === 'H1' || h.getAttribute('aria-level') === '1' });
      }
      return out;
    };
    // Is there content in rect r (viewport px): an image, a control, a link or text that is on top there?
    const CONTENT = 'img, video, canvas, svg, picture, input, textarea, select, button, a[href], [role="button"], [role="img"], [role="checkbox"], [role="switch"]';
    w.__demoContent = (r: R): boolean => {
      const vis = (el: Element, q: R) => {
        const x0 = Math.max(q.x, r.x), x1 = Math.min(q.x + q.width, r.x + r.width);
        const y0 = Math.max(q.y, r.y), y1 = Math.min(q.y + q.height, r.y + r.height);
        if (x1 <= x0 || y1 <= y0) return false;
        if (d.querySelector('[data-demo-zoom]')) return true; // mid-zoom the hit test sees the old layout: trust the geometry
        for (const [fx, fy] of [[.5, .5], [.15, .15], [.85, .85], [.15, .85], [.85, .15]]) {
          const t = d.elementFromPoint(x0 + (x1 - x0) * fx, y0 + (y1 - y0) * fy);
          if (t && !ours(t) && (t === el || el.contains(t) || t.contains(el))) return true;
        }
        return false;
      };
      for (const el of Array.from(d.body?.querySelectorAll(CONTENT) ?? [])) {
        if (ours(el)) continue;
        if (vis(el, finalMap(el)(el.getBoundingClientRect()))) return true;
      }
      const tw = d.createTreeWalker(d.body ?? root, NodeFilter.SHOW_TEXT);
      const rg = d.createRange();
      for (let n = tw.nextNode(); n; n = tw.nextNode()) {
        const p = n.parentElement;
        if (!p || !(n.nodeValue ?? '').trim() || ours(p) || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(p.tagName)) continue;
        rg.selectNodeContents(n);
        const map = finalMap(p);
        for (const q of Array.from(rg.getClientRects())) if (vis(p, map(q))) return true;
      }
      return false;
    };
    // The role badge sits in a corner that covers nothing: not the camera's target (__demoFocus),
    // not the caption, no content (images, controls, text). Phones prefer bottom-left, wide
    // viewports bottom-right. No free corner: the compact dot form; no room for that: hidden.
    // A visible badge that moves fades out and in (Web Animations: slowed by slow motion).
    w.__demoPlaceBadge = (quick = false) => {
      const b = d.getElementById(`${st}-badge`);
      if (!b || !b.classList.contains('__on') || b.dataset.busy) return;
      const vw = innerWidth, pad = 6, cls = b.className;
      const corners = ['bl', 'br', 'tl', 'tr'];
      const order = vw >= 900 ? ['br', 'bl', 'tr', 'tl'] : corners;
      const cap = d.getElementById(`${st}-cap`);
      const capBox = cap?.classList.contains('__on') ? cap.getBoundingClientRect() : null;
      const focus = (w.__demoFocus ?? null) as R | null;
      const near = (a: R, o: { x: number; y: number; width: number; height: number } | null) => !!o
        && a.x - pad < o.x + o.width && a.x + a.width + pad > o.x && a.y - pad < o.y + o.height && a.y + a.height + pad > o.y;
      const probe = (k: string, mini: boolean): R => {
        for (const c of corners) b.classList.toggle(`__${c}`, c === k);
        b.classList.toggle('__mini', mini);
        const q = b.getBoundingClientRect();
        return { x: q.left, y: q.top, width: q.width, height: q.height };
      };
      let pick: { k: string; mini: boolean } | null = null;
      for (const mini of [false, true]) {
        for (const k of order) {
          const q = probe(k, mini);
          if (!near(q, focus) && !near(q, capBox) && !w.__demoContent({ x: q.x - pad, y: q.y - pad, width: q.width + 2 * pad, height: q.height + 2 * pad })) { pick = { k, mini }; break; }
        }
        if (pick) break;
      }
      b.className = cls;
      if (!pick) { b.classList.add('__hid'); return; }
      const now = corners.find(k => b.classList.contains(`__${k}`));
      const hidden = b.classList.contains('__hid');
      if (now === pick.k && b.classList.contains('__mini') === pick.mini) { b.classList.remove('__hid'); return; }
      const p = pick;
      const apply = () => { for (const c of corners) b.classList.toggle(`__${c}`, c === p.k); b.classList.toggle('__mini', p.mini); b.classList.remove('__hid'); };
      if (hidden || getComputedStyle(b).opacity === '0') { apply(); return; }
      b.dataset.busy = '1';
      const out = b.animate([{ opacity: 1 }, { opacity: 0 }], { duration: quick ? 120 : 200, fill: 'forwards' });
      out.onfinish = () => {
        apply();
        b.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260 });
        out.cancel();
        delete b.dataset.busy;
        requestAnimationFrame(() => w.__demoPlaceBadge(true)); // the page may have changed during the fade
      };
    };
    // Content can appear under the badge between two helper calls (a photo thumbnail after an
    // upload, a scroll, the end of a zoom): check again on the next frame after any such change.
    let badgeQueued = false;
    const recheck = () => {
      if (badgeQueued) return;
      badgeQueued = true;
      requestAnimationFrame(() => { badgeQueued = false; w.__demoPlaceBadge(true); });
    };
    const oursOnly = (m: MutationRecord) => (m.type === 'childList' && m.target === root
      ? [...Array.from(m.addedNodes), ...Array.from(m.removedNodes)].every(n => n instanceof Element && n.id.startsWith(`${st}-`))
      : !!ours(m.target));
    new MutationObserver(ms => { if (ms.some(m => !oursOnly(m))) recheck(); })
      .observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['src', 'hidden', 'open'] });
    addEventListener('scroll', recheck, true);
    addEventListener('resize', recheck);
    d.addEventListener('transitionend', e => { if (e.target instanceof Element && e.target.hasAttribute('data-demo-zoom')) recheck(); }, true);
    // The address bar follows the real location (also pushState navigations). Same text as addressText().
    const fmt = (href: string) => {
      let u: URL;
      try { u = new URL(href); } catch { return ''; }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      const p = u.pathname.split('/').map(x => (x.length > 12 ? `${x.slice(0, 4)}…` : x)).join('/');
      return (cfg.host || u.host) + (p === '/' ? '' : p) + (u.search ? '?…' : '');
    };
    const tick = () => {
      const el = d.querySelector(`#${st}-bar .__url`);
      const t = fmt(location.href);
      if (el && el.textContent !== t) el.textContent = t;
    };
    tick();
    setInterval(tick, 100);
    if (cfg.bar) {
      // The app's fixed/sticky layers pinned at top 0 (a header, a modal backdrop) would hide under the bar.
      let queued = false;
      const fix = () => {
        queued = false;
        if (!d.body) return;
        for (const el of Array.from(d.body.querySelectorAll('*'))) {
          if (el.hasAttribute('data-demo-inset')) continue;
          const cs = getComputedStyle(el);
          if ((cs.position === 'fixed' || cs.position === 'sticky') && cs.top === '0px') el.setAttribute('data-demo-inset', '');
        }
      };
      new MutationObserver(ms => {
        if (!queued && ms.some(m => !ours(m.target))) { queued = true; setTimeout(fix, 50); }
      }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
      fix();
    }
    // Hand the layers to the next document (see the init script). Kept current all the time:
    // Chromium starts the next document before the old one's pagehide/unload handlers run.
    const save = () => {
      const out: Record<string, unknown> = {};
      const m = d.getElementById(`${st}-cursor`)?.style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\)/);
      if (m) { out.x = Number(m[1]); out.y = Number(m[2]); }
      const b = d.getElementById(`${st}-badge`);
      if (b?.classList.contains('__on')) {
        out.badge = {
          html: b.innerHTML, corner: (Array.from(b.classList).find(k => /^__[tb][lr]$/.test(k)) ?? '__bl').slice(2),
          mini: b.classList.contains('__mini'),
        };
      }
      const k = d.getElementById(`${st}-card`);
      if (k?.classList.contains('__on')) out.card = k.innerHTML;
      out.edge = d.getElementById(`${st}-cap`)?.classList.contains('__top') ? 'top' : 'bottom';
      const name = `${st}:${JSON.stringify(out)}`;
      if (window.name !== name) window.name = name;
    };
    w.__demoSave = save;
    save();
    setInterval(save, 50);
  };
  if (document.documentElement) go();
  else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); go(); } }).observe(document, { childList: true });
}

const INIT = new WeakSet<Page>();

function layerCfg(page: Page, s: PageState, fromName: boolean): LayerCfg {
  return {
    stage: STAGE, style: css(s.opts, s.inset), hand: CURSORS[s.opts.cursor].html, bar: s.opts.addressBar,
    host: s.opts.addressHost, x: s.x, y: s.y, edge: s.edge ?? preferredEdge(s, 1280), inset: s.inset,
    badge: s.role ? { html: s.role, corner: 'bl' } : null, card: null, fromName,
  };
}

async function inject(page: Page, s: PageState): Promise<void> {
  await applySlowmo(page, s);
  if (!INIT.has(page)) {
    INIT.add(page);
    await page.addInitScript(layers, layerCfg(page, s, true));
  }
  await page.evaluate(layers, layerCfg(page, s, false));
  await page.evaluate(() => { (window as any).__demoNode = true; });
}

export async function mountCursor(page: Page, opts: CameraOptions = {}): Promise<void> {
  // viewportSize() is null without viewport emulation (DEMO_SCALE > 1): ask the page.
  const vp = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const prev = STATE.get(page);
  const envCursor = process.env.DEMO_CURSOR as CursorStyle | undefined;
  const cursor = opts.cursor ?? (envCursor && envCursor in CURSORS ? envCursor : 'finger');
  const addressBar = opts.addressBar ?? envOn('DEMO_ADDRESS_BAR');
  const s: PageState = {
    opts: {
      accent: opts.accent ?? '#6C5CE7',
      font: opts.font ?? 'Inter, ui-sans-serif, system-ui, sans-serif',
      root: opts.root ?? 'body',
      captionPosition: opts.captionPosition ?? 'auto',
      cursor,
      addressBar,
      addressHost: opts.addressHost ?? process.env.DEMO_ADDRESS_HOST ?? '',
      roleBadge: opts.roleBadge ?? envOn('DEMO_ROLE_BADGE'),
      sceneCards: opts.sceneCards ?? envOn('DEMO_SCENE_CARDS'),
      scanScene: opts.scanScene ?? envOn('DEMO_SCAN_SCENE'),
    },
    x: prev?.x ?? vp.width / 2,
    y: prev?.y ?? vp.height / 2,
    cdp: prev?.cdp,
    inset: addressBar ? BAR_HEIGHT : 0,
    role: prev?.role,
  };
  s.edge = preferredEdge(s, vp.width);
  STATE.set(page, s);
  await inject(page, s);
}

/** Re-mount the layers if a navigation removed them. Every helper calls this first. */
async function ensure(page: Page): Promise<PageState | undefined> {
  const s = STATE.get(page);
  if (!s) return undefined;
  // A new document: the init script may have mounted the layers already, but slow motion and
  // anything it missed come from here.
  const there = await page.evaluate(() => !!(window as any).__demoNode).catch(() => true);
  if (!there) {
    s.focus = undefined; // the last target was on the old page: captions and the badge must not dodge it
    await inject(page, s);
  }
  return s;
}

/** The story-context switches in effect for this page (after `mountCursor`), for a spec's checks. */
export function features(page: Page): { addressBar: boolean; roleBadge: boolean; sceneCards: boolean; scanScene: boolean } {
  const o = STATE.get(page)?.opts;
  return { addressBar: !!o?.addressBar, roleBadge: !!o?.roleBadge, sceneCards: !!o?.sceneCards, scanScene: !!o?.scanScene };
}

/** Selectors of the layers, for a spec's checks (`#__demo-bar .__url`, `#__demo-badge`, `#__demo-card`, `#__demo-cap`). */
export const LAYER = { bar: `#${STAGE}-bar .__url`, badge: `#${STAGE}-badge`, card: `#${STAGE}-card`, scan: `#${STAGE}-scan`, cap: `#${STAGE}-cap` };

const escHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Keep the role badge in a free corner: not over the last glide or zoom target, not over the
 * caption, and not over page content (images, controls, links, text). With no free corner it
 * shrinks to its dot, and with no room for that it fades out until a corner is free. The page
 * side (`__demoPlaceBadge` in `layers`) also checks again whenever the page changes.
 */
async function placeBadge(page: Page, s: PageState): Promise<void> {
  if (!s.role) return;
  await page.evaluate(focus => {
    const w = window as any;
    w.__demoFocus = focus;
    w.__demoPlaceBadge?.(false);
  }, s.focus ?? null);
}

/**
 * The role badge: who is holding the device, e.g. `setRole(page, 'Tenant', 'not logged in')` →
 * "Tenant · not logged in". Shown until the next call; `null` hides it. Survives navigations.
 * No-op when the badge is off (DEMO_ROLE_BADGE=0).
 */
export async function setRole(page: Page, role: string | null, detail?: string): Promise<void> {
  const s = await ensure(page);
  if (!s || !s.opts.roleBadge) return;
  s.role = role === null ? null : `<span class="__dot"></span><span><b>${escHtml(role)}</b>${detail ? ` · ${escHtml(detail)}` : ''}</span>`;
  await page.evaluate(({ stage, html }) => {
    const b = document.getElementById(`${stage}-badge`);
    if (!b) return;
    if (html === null) { b.classList.remove('__on'); return; }
    if (b.classList.contains('__on') && b.innerHTML !== html) {
      const out = b.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' });
      out.onfinish = () => { b.innerHTML = html; b.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260 }); out.cancel(); };
      return;
    }
    b.innerHTML = html;
    b.classList.add('__on');
  }, { stage: STAGE, html: s.role });
  await wait(page, 480);
  await placeBadge(page, s);
}

export interface SceneCard {
  /** Large line: where we are, e.g. "In the office". */
  headline: string;
  /** One short line under it: who does what. */
  sub?: string;
  /** Small uppercase line above the headline, e.g. "Scene 2 of 3". */
  kicker?: string;
  /** A line icon above it all. Default 'phone'. */
  icon?: 'phone' | 'desktop' | 'none';
}

const ICONS = {
  phone: '<svg width="30" height="38" viewBox="0 0 30 38" fill="none" stroke="#fff" stroke-width="2.4"><rect x="3" y="2" width="24" height="34" rx="5"/><path d="M12 31h6" stroke-linecap="round"/></svg>',
  desktop: '<svg width="40" height="34" viewBox="0 0 40 34" fill="none" stroke="#fff" stroke-width="2.4"><rect x="2" y="2" width="36" height="23" rx="3.5"/><path d="M14 32h12M20 25v7" stroke-linecap="round"/></svg>',
  none: '',
};

/**
 * A full-screen title card in the brand colour and font, at every change of app or person:
 * fades in, holds `hold` ms (output time), fades out. It is a layer in the page, so there is no
 * video stitching; it covers the app only while it is up, never during an interaction.
 *
 * `during` runs while the card covers the screen: navigate, sign in, switch role there. A card
 * up at a navigation is mounted again before the next document paints, so the load never shows.
 * Its time counts toward `hold`. `instant`: up at once, no fade in: the opening card, with
 * `beat(page, 700)` then `cue` inside `during` (cue keeps 0.4 s of wall time before its mark, and the video lags the page).
 * With DEMO_SCENE_CARDS=0 only `during` runs.
 */
export async function sceneCard(page: Page, card: SceneCard,
  opts: { hold?: number; during?: () => Promise<void>; instant?: boolean } = {}): Promise<void> {
  const s = await ensure(page);
  if (!s || !s.opts.sceneCards) { await opts.during?.(); return; }
  const hold = opts.hold ?? 2000;
  const icon = ICONS[card.icon ?? 'phone'];
  const html = `<div class="__in">${icon ? `<div class="__icon">${icon}</div>` : ''}`
    + (card.kicker ? `<div class="__kicker">${escHtml(card.kicker)}</div>` : '')
    + `<div class="__head">${escHtml(card.headline)}</div>`
    + (card.sub ? `<div class="__sub">${escHtml(card.sub)}</div>` : '') + '</div>';
  const show = (instant: boolean) => page.evaluate(({ stage, html, instant }) => {
    const k = document.getElementById(`${stage}-card`);
    if (!k) return;
    if (k.classList.contains('__on') && k.innerHTML === html) return;
    if (instant) k.style.transition = 'none';
    k.innerHTML = html;
    void k.offsetWidth;
    k.classList.add('__on');
    if (instant) { void k.offsetWidth; k.style.transition = ''; }
  }, { stage: STAGE, html, instant });
  await show(!!opts.instant);
  if (!opts.instant) await wait(page, 500);
  const t0 = Date.now();
  if (opts.during) {
    await page.evaluate(() => (window as any).__demoSave?.());
    await opts.during();
    await ensure(page);
    await show(true); // in case the init script could not carry it over
  }
  await wait(page, Math.max(400, hold - (Date.now() - t0) / SLOWMO));
  await page.evaluate(stage => document.getElementById(`${stage}-card`)?.classList.remove('__on'), STAGE);
  await wait(page, 520);
}

export interface ScanSceneOptions {
  /** The printed label: a PNG/JPEG file path or a data: URL (render the app's real label). */
  image: string;
  /** The link the QR code holds; the chip shows it as `addressText(link)`. */
  link: string;
  /** Where the QR code sits inside the label image, as fractions [x0, y0, x1, y1]. Default: the whole image. */
  qrBox?: [number, number, number, number];
  /** CSS `background` of the surface the label is stuck on. Default: dark painted metal. */
  surface?: string;
  /** Top hint. Default 'Point the camera at the QR code'. */
  hint?: string;
  /** Chip label and button. Default 'QR code' / 'Open'. */
  label?: string;
  action?: string;
}

/**
 * A phone camera scanning a printed QR label: the label on a surface comes closer, the
 * viewfinder closes in on the code and locks, a scan line sweeps, and a chip with the link pops
 * up; the finger taps it. Then navigate to the link yourself (the overlay goes with the page).
 * The overlay covers the address bar: it is the camera app. With DEMO_SCAN_SCENE=0 it returns
 * at once. Returns the chip text, for the spec's checks.
 *
 * `scanScene` = `prepareScan` (the still camera view, instantly: mount it under an opening
 * scene card's `during`) + `playScan` (the motion and the tap).
 */
export async function scanScene(page: Page, o: ScanSceneOptions): Promise<string> {
  const text = await prepareScan(page, o);
  await playScan(page);
  return text;
}

export async function prepareScan(page: Page, o: ScanSceneOptions): Promise<string> {
  const s = await ensure(page);
  const text = addressText(o.link, s?.opts.addressHost);
  if (!s || !s.opts.scanScene) return text;
  const src = o.image.startsWith('data:') ? o.image
    : `data:image/${/\.jpe?g$/i.test(o.image) ? 'jpeg' : 'png'};base64,${fs.readFileSync(o.image).toString('base64')}`;
  await page.evaluate(({ stage, src, text, o }) => {
    document.getElementById(`${stage}-scan`)?.remove();
    const v = document.createElement('div');
    v.id = `${stage}-scan`;
    const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    v.innerHTML = `<div class="__world"><div class="__surface"></div><div class="__wrap"><div class="__sticker"><img alt="QR label"></div>`
      + '<div class="__vf"><i></i><i></i><i></i><i></i><div class="__line"></div></div></div></div>'
      + (o.hint === '' ? '' : `<div class="__hint">${esc(o.hint ?? 'Point the camera at the QR code')}</div>`)
      + `<div class="__chip" role="button"><div><span class="__k">${esc(o.label ?? 'QR code')}</span><span class="__u">${esc(text)}</span></div>`
      + `<span class="__open">${esc(o.action ?? 'Open')}</span></div>`;
    (v.querySelector('.__surface') as HTMLElement).style.background = o.surface
      ?? 'radial-gradient(120% 60% at 30% 20%, #59606B 0%, #2E333B 55%, #1B1E24 100%)';
    (v.querySelector('img') as HTMLImageElement).src = src;
    const [x0, y0, x1, y1] = o.qrBox ?? [0, 0, 1, 1];
    const vf = v.querySelector('.__vf') as HTMLElement;
    // Start wide around the whole label; scanScene() closes in on the code.
    Object.assign(vf.style, { left: '-9%', top: '-16%', width: '118%', height: '132%' });
    vf.dataset.lock = JSON.stringify({ left: `${x0 * 100 - 4}%`, top: `${y0 * 100 - 6}%`, width: `${(x1 - x0) * 100 + 8}%`, height: `${(y1 - y0) * 100 + 12}%` });
    document.documentElement.appendChild(v);
  }, { stage: STAGE, src, text, o: { ...o, image: '' } });
  await page.locator(`${LAYER.scan} img`).evaluate((img: HTMLImageElement) => img.decode());
  await page.evaluate(stage => {
    const v = document.getElementById(`${stage}-scan`);
    if (!v) return;
    v.style.transition = 'none';
    v.classList.add('__on');
    void v.offsetWidth;
    v.style.transition = '';
  }, STAGE);
  return text;
}

export async function playScan(page: Page): Promise<void> {
  const s = await ensure(page);
  if (!s || !s.opts.scanScene || !(await page.locator(LAYER.scan).count())) return;
  await page.evaluate(stage => document.querySelector(`#${stage}-scan .__world`)?.classList.add('__go'), STAGE);
  await wait(page, 1300);
  await page.evaluate(stage => {
    const vf = document.querySelector(`#${stage}-scan .__vf`) as HTMLElement | null;
    if (!vf) return;
    Object.assign(vf.style, JSON.parse(vf.dataset.lock ?? '{}'));
    vf.classList.add('__sweep');
  }, STAGE);
  await wait(page, 1500);
  await page.evaluate(stage => document.querySelector(`#${stage}-scan .__vf`)?.classList.add('__lock'), STAGE);
  await wait(page, 500);
  await page.evaluate(stage => document.querySelector(`#${stage}-scan .__chip`)?.classList.add('__on'), STAGE);
  await wait(page, 900);
  await glideAndClick(page, `${LAYER.scan} .__chip`, 700);
}

export interface Coach {
  /** Small uppercase label, e.g. "Step 2 of 4". */
  step?: string;
  title: string;
  /** Optional second line. `*asterisks*` mark the key term. */
  note?: string;
}

function preferredEdge(s: PageState, width: number): 'top' | 'bottom' {
  const p = s.opts.captionPosition;
  return p === 'auto' ? (width >= 900 ? 'bottom' : 'top') : p;
}

/**
 * Place the caption where it covers neither what the camera is on (the last glide or zoom target)
 * nor the page title (the visible h1/h2 under the address bar, where it will be after a running
 * zoom): its preferred edge, else the other edge, else just below the title. When every place
 * covers something, the camera target wins over the title. A visible caption that has to move
 * fades out and back in at the new place.
 */
async function placeCaption(page: Page, s: PageState): Promise<void> {
  const pref = preferredEdge(s, await page.evaluate(() => innerWidth));
  const r = await page.evaluate(({ stage, focus, pref, topGap }) => {
    const cap = document.getElementById(`${stage}-cap`);
    if (!cap) return null;
    type Box = { x: number; y: number; width: number; height: number };
    const vh = innerHeight, gap = 44, m = 12;
    const h = cap.offsetHeight, w = cap.offsetWidth, left = (innerWidth - w) / 2;
    const span = (p: string | number) => (p === 'top' ? [topGap, topGap + h] : p === 'bottom' ? [vh - gap - h, vh - gap] : [+p, +p + h]);
    const covers = (p: string | number, o: Box | null) => {
      if (!o || !h) return false;
      const [t, b] = span(p);
      return o.x < left + w + m && o.x + o.width > left - m && o.y < b + m && o.y + o.height > t - m;
    };
    const titles: (Box & { main: boolean })[] = (window as any).__demoHeadings?.() ?? [];
    const cands: (string | number)[] = [pref, pref === 'top' ? 'bottom' : 'top'];
    const upper = titles.filter(t => t.y + t.height <= vh / 2);
    if (upper.length) {
      const below = Math.round(Math.max(...upper.map(t => t.y + t.height)) + 14);
      if (below + h <= vh - gap) cands.push(below);
    }
    // No free place: keep off the camera target, and cover as few titles as possible (an h1 counts 3).
    const cost = (p: string | number) => (covers(p, focus) ? 100 : 0) + titles.reduce((n, t) => n + (covers(p, t) ? (t.main ? 3 : 1) : 0), 0);
    const pos = cands.reduce((best, p) => (cost(p) < cost(best) ? p : best), cands[0]);
    const now = cap.classList.contains('__top') ? (cap.style.top ? parseFloat(cap.style.top) : 'top') : 'bottom';
    const same = typeof pos === 'number' && typeof now === 'number' ? Math.abs(pos - now) < 2 : pos === now;
    return { pos, same, on: cap.classList.contains('__on'), dbg: { cands, h, focus, titles } };
  }, { stage: STAGE, focus: s.focus ?? null, pref, topGap: capTop(s.inset) });
  if (!r) return;
  if (process.env.DEMO_DEBUG) console.log(`[camera] caption -> ${r.pos} ${JSON.stringify(r.dbg, (k, v) => (typeof v === 'number' ? Math.round(v) : v))}`);
  s.edge = r.pos === 'bottom' ? 'bottom' : 'top';
  if (r.same) return;
  if (r.on) {
    await page.evaluate(stage => document.getElementById(`${stage}-cap`)?.classList.remove('__on'), STAGE);
    await wait(page, 380);
  }
  await page.evaluate(({ stage, pos, on }) => {
    const cap = document.getElementById(`${stage}-cap`);
    if (!cap) return;
    cap.style.transition = 'none'; // jump while invisible
    cap.classList.toggle('__top', pos !== 'bottom');
    cap.classList.toggle('__bottom', pos === 'bottom');
    cap.style.top = typeof pos === 'number' ? `${pos}px` : '';
    void cap.offsetWidth;
    cap.style.transition = '';
    if (on) cap.classList.add('__on');
  }, { stage: STAGE, pos: r.pos, on: r.on });
}

/** Show a coach-mark caption and hold it for `hold` ms. Pass `null` to hide it. */
export async function say(page: Page, coach: Coach | null, hold = 0): Promise<void> {
  const s = await ensure(page);
  const on = await page.evaluate(({ stage, coach }) => {
    const cap = document.getElementById(`${stage}-cap`);
    if (!cap) return false;
    if (coach === null) { cap.classList.remove('__on'); return false; }
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\*(.+?)\*/g, '<b>$1</b>');
    cap.innerHTML =
      (coach.step ? `<span class="__eyebrow">${esc(coach.step)}</span>` : '') +
      `<span class="__title">${esc(coach.title)}</span>` +
      (coach.note ? `<span class="__note">${esc(coach.note)}</span>` : '');
    return true;
  }, { stage: STAGE, coach });
  if (on) {
    if (s) await placeCaption(page, s); // measured with the new text, before it shows
    await page.evaluate(stage => document.getElementById(`${stage}-cap`)?.classList.add('__on'), STAGE);
  }
  if (s) await placeBadge(page, s);
  await wait(page, hold || 400);
}

/** Ring an element and dim everything else. Pass `null` to clear it. */
export async function spotlight(page: Page, selector: Target | null): Promise<void> {
  await ensure(page);
  if (selector === null) {
    await page.evaluate(({ stage }) => document.getElementById(`${stage}-spot`)?.classList.remove('__on'), { stage: STAGE });
    await wait(page, 400);
    return;
  }
  const box = await boxOf(page, selector);
  await page.evaluate(({ stage, box }) => {
    const el = document.getElementById(`${stage}-spot`);
    if (!el) return;
    const pad = 8;
    Object.assign(el.style, {
      left: `${box.x - pad}px`, top: `${box.y - pad}px`,
      width: `${box.width + pad * 2}px`, height: `${box.height + pad * 2}px`,
    });
    el.classList.add('__on');
  }, { stage: STAGE, box });
  await wait(page, 500);
}

/**
 * Scroll the page to `top` (CSS px) smoothly, on the animation clock, so it slows down with
 * slow-motion capture (a native smooth scroll would not). Use it instead of window.scrollTo.
 */
export async function scrollPageTo(page: Page, top: number, ms = 650): Promise<void> {
  await ensure(page);
  const moved = await page.evaluate(({ top, ms }) => {
    const from = scrollY;
    const to = Math.max(0, Math.min(top, document.scrollingElement!.scrollHeight - innerHeight));
    if (Math.abs(to - from) < 2) return false;
    const now = () => Number(document.timeline.currentTime ?? performance.now());
    const t0 = now();
    const step = () => {
      const t = Math.min(1, (now() - t0) / ms);
      const e = t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      window.scrollTo({ left: scrollX, top: from + (to - from) * e, behavior: 'instant' });
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return true;
  }, { top, ms });
  if (moved) await wait(page, ms + 80);
}

/**
 * Resolve a selector fast: a typo should fail in seconds, not eat the whole test timeout.
 * Scrolls the element into view first (smoothly), so the cursor goes where the click will
 * land (Playwright would scroll on click anyway, after the cursor already went off-screen).
 */
async function boxOf(page: Page, selector: Target) {
  const el = locate(page, selector);
  await el.waitFor({ state: 'visible', timeout: 8000 });
  if (!(await isZoomed(page))) {
    const target = await el.evaluate((n, inset) => {
      const r = n.getBoundingClientRect(), m = 24;
      if (r.top >= inset + m && r.bottom <= innerHeight - m) return null;
      return scrollY + r.top - inset - Math.max(m, (innerHeight - inset - r.height) / 2);
    }, STATE.get(page)?.inset ?? 0);
    if (target !== null) await scrollPageTo(page, target);
    await el.scrollIntoViewIfNeeded({ timeout: 8000 });
  }
  const b = await el.boundingBox();
  if (!b) throw new Error(`no bounding box for ${describe(selector)}`);
  return b;
}

async function isZoomed(page: Page): Promise<boolean> {
  return page.evaluate(() => !!document.querySelector('[data-demo-zoom]'));
}

/** The cursor's spot as the page last left it (caret-follow pans move it in the page). */
async function syncCursor(page: Page, s: PageState): Promise<void> {
  const p = await page.evaluate(stage => {
    const m = document.getElementById(`${stage}-cursor`)?.style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\)/);
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
  }, STAGE).catch(() => null);
  if (p) { s.x = p.x; s.y = p.y; }
}

async function setAway(page: Page, away: boolean): Promise<void> {
  await page.evaluate(({ stage, away }) =>
    document.getElementById(`${stage}-cursor`)?.classList.toggle('__away', away), { stage: STAGE, away });
}

/** Move the drawn cursor along a slight arc; longer moves take a little longer, like a hand. */
async function moveCursor(page: Page, s: PageState, x: number, y: number): Promise<void> {
  await syncCursor(page, s);
  await setAway(page, false);
  const dist = Math.hypot(x - s.x, y - s.y);
  if (dist < 1) return;
  const ms = Math.round(Math.min(1100, Math.max(450, 380 + dist * 0.9)));
  await page.evaluate(({ stage, from, to, ms, ease }) => {
    const el = document.getElementById(`${stage}-cursor`);
    if (!el) return;
    // Quadratic bezier with the control point pushed sideways: a hand never moves in a ruler line.
    const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;
    const dx = to.x - from.x, dy = to.y - from.y;
    const bend = 0.12 * (dx >= 0 ? 1 : -1);
    const cx = mx - dy * bend, cy = my + dx * bend;
    const frames: Keyframe[] = [];
    for (let i = 0; i <= 48; i++) {
      const t = i / 48;
      const px = (1 - t) ** 2 * from.x + 2 * (1 - t) * t * cx + t ** 2 * to.x;
      const py = (1 - t) ** 2 * from.y + 2 * (1 - t) * t * cy + t ** 2 * to.y;
      frames.push({ transform: `translate(${px}px, ${py}px)` });
    }
    el.style.transform = `translate(${to.x}px, ${to.y}px)`;
    el.animate(frames, { duration: ms, easing: ease });
  }, { stage: STAGE, from: { x: s.x, y: s.y }, to: { x, y }, ms, ease: EASE });
  s.x = x; s.y = y;
  await wait(page, ms + 70);
}

/** Ease the cursor to the centre of an element. */
export async function glideTo(page: Page, selector: Target): Promise<void> {
  const s = await ensure(page);
  const box = await boxOf(page, selector);
  if (s) s.focus = box;
  if (s) await placeCaption(page, s); // a caption up over the new target (or over a title scrolled under it) moves
  if (s) await placeBadge(page, s);
  if (s) await moveCursor(page, s, box.x + box.width / 2, box.y + box.height / 2);
}

/**
 * Ease the cursor to a viewport point (CSS px), with no target: park the finger off the
 * text that the next zoom shows. A negative x or y counts from the right or bottom edge.
 * The camera focus (what the caption keeps clear of) does not change.
 */
export async function glideToPoint(page: Page, x: number, y: number): Promise<void> {
  const s = await ensure(page);
  if (!s) return;
  const v = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  await moveCursor(page, s, x < 0 ? v.w + x : x, y < 0 ? v.h + y : y);
}

/** The tap: finger press + ripple at the tip (or the ripple alone for the arrow and dot). */
export async function tap(page: Page): Promise<void> {
  await ensure(page);
  await page.evaluate(({ stage }) => {
    const el = document.getElementById(`${stage}-cursor`);
    if (!el) return;
    el.classList.remove('__tap');
    void el.offsetWidth;
    el.classList.add('__tap');
  }, { stage: STAGE });
}

/**
 * Glide to an element, rest on it for `dwell` ms (people look before they click),
 * tap, then really click it.
 */
export async function glideAndClick(page: Page, selector: Target, dwell = 350): Promise<void> {
  await glideTo(page, selector);
  await wait(page, dwell);
  await tap(page);
  await wait(page, 150); // the click lands at the deepest point of the press
  await locate(page, selector).click();
  await wait(page, 450);
}

/**
 * Type into the focused element at a human pace: uneven gaps between keys and a short
 * pause after a word or a sentence. `delay` is the average gap in ms. A finger cursor lifts
 * off the screen while the keyboard types; it comes back on the next move.
 */
export async function typeHuman(page: Page, text: string, delay = 70): Promise<void> {
  const s = await ensure(page);
  if (s?.opts.cursor === 'finger') await setAway(page, true);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647); // deterministic: re-records match
  for (const ch of text) {
    await page.keyboard.type(ch);
    let gap = delay * (0.55 + rnd() * 0.9);
    if (ch === ' ') gap += delay * 0.6;
    if (/[.,!?@]/.test(ch)) gap += delay * 2.2;
    await wait(page, Math.round(gap));
  }
}

/** Glide to an input, click it and type at a human pace. */
export async function glideAndType(page: Page, selector: Target, text: string, delay = 70): Promise<void> {
  await glideAndClick(page, selector);
  await typeHuman(page, text, delay);
  await wait(page, 300);
}

/**
 * Zoom toward an element. The DOM is scaled, not the video, so text stays crisp.
 *
 * The element is centred when it fits on screen at that scale; when it doesn't (a full-width
 * field on a phone), its start edge stays visible, which is where the typing happens. The page
 * never slides past its own edges, and it works on a scrolled page. The cursor rides along,
 * so it still points at the same thing.
 *
 * A target inside a position:fixed layer (an app modal, a sheet) zooms that layer, not the root:
 * a transformed root would become the containing block of the fixed layer and move it off screen.
 *
 * Editable targets (input, textarea, contenteditable) get a caret camera while zoomed: the
 * zoom pans smoothly to keep the caret on screen, and the browser's own caret reveal (which
 * would scroll the page sideways, because the scaled page overflows the viewport) is undone
 * before it paints. So any field can zoom as far as you like; nothing is capped.
 */
export async function zoomTo(page: Page, selector: Target, scale = 1.5): Promise<void> {
  const s = await ensure(page);
  const box = await boxOf(page, selector);
  if (s) await syncCursor(page, s);
  const handle = await locate(page, selector).elementHandle();
  const cur = await page.evaluate(({ root, stage, box, scale, cursor, ms, target, inset }) => {
    // What to scale: the layer that is already zoomed; else the target's position:fixed layer
    // (a modal, a sheet, a viewer), which a transformed root would knock out of the viewport
    // (a transform makes the root the containing block of fixed children); else the root.
    const fixedLayer = (n: Element | null) => {
      for (let a = n; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        if (getComputedStyle(a).position === 'fixed') return a as HTMLElement;
      }
      return null;
    };
    const app = (document.querySelector('[data-demo-zoom]') ?? fixedLayer(target as Element | null) ?? document.querySelector(root)) as HTMLElement | null;
    if (!app) return null;
    if (!app.dataset.demoZoom) app.dataset.demoOrig = app.style.transform;
    const vw = window.innerWidth, vh = window.innerHeight, m = 16;
    const oldS = Number(app.dataset.demoS ?? 1), oldTx = Number(app.dataset.demoTx ?? 0), oldTy = Number(app.dataset.demoTy ?? 0);
    const r = app.getBoundingClientRect();
    // Untransformed position of the root on screen, and the target in root coordinates.
    const L0 = r.left - oldTx, T0 = r.top - oldTy;
    const W = r.width / oldS, H = r.height / oldS;
    const ex = (box.x - r.left) / oldS, ey = (box.y - r.top) / oldS;
    const ew = box.width / oldS, eh = box.height / oldS;
    // `lo`: where the visible band starts (below the address bar for y).
    const place = (size: number, view: number, lo: number) =>
      (size * scale <= view - lo - 2 * m ? lo + (view - lo - size * scale) / 2 : lo + m);
    // Keep the page covering the visible band: no empty band beside a zoomed page.
    const clamp = (t: number, o: number, size: number, view: number, lo: number) =>
      size * scale >= view - lo ? Math.min(lo - o, Math.max(view - o - size * scale, t)) : t;
    const tx = clamp(place(ew, vw, 0) - L0 - scale * ex, L0, W, vw, 0);
    const ty = clamp(place(eh, vh, inset) - T0 - scale * ey, T0, H, vh, inset);
    // Where the cursor's page point lands after the zoom.
    const px = (cursor.x - r.left) / oldS, py = (cursor.y - r.top) / oldS;
    const next = {
      x: L0 + tx + scale * px, y: T0 + ty + scale * py,
      // Where the target lands: the caption keeps clear of it.
      focus: { x: L0 + tx + scale * ex, y: T0 + ty + scale * ey, width: scale * ew, height: scale * eh },
    };
    app.classList.add(`${stage}-zooming`);
    app.style.transformOrigin = '0 0';
    app.dataset.demoZoom = '1';
    app.dataset.demoS = String(scale); app.dataset.demoTx = String(tx); app.dataset.demoTy = String(ty);
    app.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    const c = document.getElementById(`${stage}-cursor`);
    if (c) {
      c.animate([{ transform: c.style.transform }, { transform: `translate(${next.x}px, ${next.y}px)` }],
        { duration: ms, easing: 'cubic-bezier(.4,0,.2,1)' });
      c.style.transform = `translate(${next.x}px, ${next.y}px)`;
    }

    // The caret camera, for editable targets.
    const w = window as any;
    w.__demoFollow?.stop();
    const el = target as HTMLElement | null;
    const editable = !!el && (el.matches('textarea, input') || el.isContentEditable);
    if (!el || !editable) return next;
    const saved = { x: scrollX, y: scrollY };
    const ancestors: [Element, number, number][] = [];
    for (let a = el.parentElement; a; a = a.parentElement) ancestors.push([a, a.scrollLeft, a.scrollTop]);
    const stats = { undone: 0, frames: 0, maxPaintedOffset: 0 };
    const unscroll = () => {
      // The browser revealed the caret by scrolling the (overflowing, scaled) page: undo it.
      if (scrollX !== saved.x || scrollY !== saved.y) {
        stats.undone++;
        window.scrollTo({ left: saved.x, top: saved.y, behavior: 'instant' });
      }
      for (const [a, l, t] of ancestors) if (a.scrollLeft !== l || a.scrollTop !== t) { stats.undone++; a.scrollLeft = l; a.scrollTop = t; }
    };
    // Proof for the log: the page offset as each frame is about to paint (rAF runs after scroll events).
    let live = true;
    const sample = () => {
      if (!live) return;
      stats.frames++;
      stats.maxPaintedOffset = Math.max(stats.maxPaintedOffset,
        Math.abs(document.scrollingElement!.scrollLeft - saved.x), Math.abs(document.scrollingElement!.scrollTop - saved.y));
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    // Caret position inside the field, in unscaled CSS px from the field's border box.
    const caret = (): { x: number; y: number; h: number } | null => {
      const cs = getComputedStyle(el);
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25;
      const fr = el.getBoundingClientRect(), k = Number(app.dataset.demoS ?? 1);
      if (el.isContentEditable) {
        const sel = getSelection();
        if (!sel?.rangeCount) return null;
        const rg = sel.getRangeAt(0).cloneRange(); rg.collapse(false);
        const cr = rg.getClientRects()[0];
        return cr ? { x: (cr.left - fr.left) / k, y: (cr.top - fr.top) / k, h: lh } : null;
      }
      const f = el as HTMLInputElement | HTMLTextAreaElement;
      const mirror = document.createElement('div');
      mirror.id = `${stage}-mirror`; // ours: the badge's change watcher ignores it
      for (const p of ['boxSizing', 'width', 'height', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
        'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle', 'fontFamily',
        'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing',
        'textIndent', 'tabSize', 'wordBreak', 'overflowWrap'] as const) (mirror.style as any)[p] = cs[p];
      Object.assign(mirror.style, {
        position: 'absolute', left: '-99999px', top: '0', visibility: 'hidden', overflow: 'hidden',
        whiteSpace: f.tagName === 'TEXTAREA' ? 'pre-wrap' : 'pre',
      });
      const at = f.selectionEnd ?? f.value.length;
      mirror.textContent = f.value.slice(0, at);
      const mark = document.createElement('span');
      mark.textContent = f.value.slice(at) || '.';
      mirror.appendChild(mark);
      document.documentElement.appendChild(mirror); // outside the scaled root
      const x = mark.offsetLeft - f.scrollLeft, y = mark.offsetTop - f.scrollTop;
      mirror.remove();
      return { x, y, h: lh };
    };
    const ePage = { x: ex, y: ey }; // the field in root coordinates (layout does not move while typing)
    // A calm pan: text moving fast across the screen strobes (reads as doubled) at 60 fps.
    const panMs = 720, panEase = 'cubic-bezier(.42,0,.25,1)';
    const pan = () => {
      unscroll();
      const p = caret();
      if (!p) return;
      const k = Number(app.dataset.demoS), oTx = Number(app.dataset.demoTx), oTy = Number(app.dataset.demoTy);
      const cx = L0 + oTx + k * (ePage.x + p.x), cy = T0 + oTy + k * (ePage.y + p.y);
      const left = 28, right = vw - 56, top = inset + 24, bottom = vh - 24 - k * p.h;
      let tx = oTx, ty = oTy;
      // Keep a lead in front of the caret, so the pan happens in a few calm moves, not per key.
      if (cx > right) tx -= cx - (vw * 0.55);
      else if (cx < left) tx += left + vw * 0.1 - cx;
      if (cy > bottom) ty -= cy - vh * 0.5;
      else if (cy < top) ty += top + vh * 0.2 - cy;
      tx = clamp(tx, L0, W, vw, 0); ty = clamp(ty, T0, H, vh, inset);
      if (Math.abs(tx - oTx) < 1 && Math.abs(ty - oTy) < 1) return;
      app.dataset.demoTx = String(tx); app.dataset.demoTy = String(ty);
      app.style.transition = `transform ${panMs}ms ${panEase}`;
      app.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
      const c = document.getElementById(`${stage}-cursor`);
      const m = c?.style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\)/);
      if (c && m) {
        const to = `translate(${Number(m[1]) + tx - oTx}px, ${Number(m[2]) + ty - oTy}px)`;
        c.animate([{ transform: c.style.transform }, { transform: to }], { duration: panMs, easing: panEase });
        c.style.transform = to;
      }
    };
    const onScroll = () => unscroll();
    document.addEventListener('scroll', onScroll, true);
    el.addEventListener('input', pan);
    document.addEventListener('selectionchange', pan);
    w.__demoFollow = {
      stop() {
        live = false;
        document.removeEventListener('scroll', onScroll, true);
        el.removeEventListener('input', pan);
        document.removeEventListener('selectionchange', pan);
        delete w.__demoFollow;
        return stats;
      },
    };
    return next;
  }, {
    root: s?.opts.root ?? 'body', stage: STAGE, box, scale, cursor: { x: s?.x ?? 0, y: s?.y ?? 0 }, ms: ZOOM_MS,
    target: handle, inset: s?.inset ?? 0,
  });
  await handle?.dispose();
  const t0 = Date.now();
  if (s && cur) {
    s.x = cur.x; s.y = cur.y; s.focus = cur.focus;
    await placeCaption(page, s); // during the zoom: a caption over the target moves away
    await placeBadge(page, s); // and so does the role badge
  }
  await page.waitForTimeout(Math.max(0, (ZOOM_MS + 100) * SLOWMO - (Date.now() - t0)));
}

export async function zoomOut(page: Page): Promise<void> {
  const s = await ensure(page);
  if (s) await syncCursor(page, s);
  const cur = await page.evaluate(({ root, stage, cursor, ms, focus }) => {
    const caret = (window as any).__demoFollow?.stop() ?? null;
    const app = (document.querySelector('[data-demo-zoom]') ?? document.querySelector(root)) as HTMLElement | null;
    if (!app?.dataset.demoZoom) return null;
    const oldS = Number(app.dataset.demoS ?? 1), oldTx = Number(app.dataset.demoTx ?? 0), oldTy = Number(app.dataset.demoTy ?? 0);
    const r = app.getBoundingClientRect();
    const L0 = r.left - oldTx, T0 = r.top - oldTy;
    const next = { x: L0 + (cursor.x - r.left) / oldS, y: T0 + (cursor.y - r.top) / oldS };
    app.style.transition = '';
    app.style.transform = 'translate(0px, 0px) scale(1)';
    app.dataset.demoS = '1'; app.dataset.demoTx = '0'; app.dataset.demoTy = '0'; // the target, for finalMap
    const c = document.getElementById(`${stage}-cursor`);
    if (c) {
      c.animate([{ transform: c.style.transform }, { transform: `translate(${next.x}px, ${next.y}px)` }],
        { duration: ms, easing: 'cubic-bezier(.4,0,.2,1)' });
      c.style.transform = `translate(${next.x}px, ${next.y}px)`;
    }
    const back = focus && {
      x: L0 + (focus.x - r.left) / oldS, y: T0 + (focus.y - r.top) / oldS, width: focus.width / oldS, height: focus.height / oldS,
    };
    return { ...next, caret, focus: back };
  }, { root: s?.opts.root ?? 'body', stage: STAGE, cursor: { x: s?.x ?? 0, y: s?.y ?? 0 }, ms: ZOOM_MS, focus: s?.focus ?? null });
  if (s && cur) {
    s.x = cur.x; s.y = cur.y; s.focus = cur.focus ?? undefined;
    await placeCaption(page, s); // the page title comes back into view: a caption up there moves
    await placeBadge(page, s);
  }
  if (cur?.caret && process.env.DEMO_DEBUG) {
    console.log(`[camera] caret camera: ${cur.caret.undone} browser scroll(s) undone, `
      + `max page offset at paint ${cur.caret.maxPaintedOffset}px over ${cur.caret.frames} frames`);
  }
  await wait(page, ZOOM_MS + 100);
  // Drop the identity transform too: any transform makes the root a containing block for
  // position:fixed children, which breaks the app's own modals and bottom sheets.
  await page.evaluate(({ stage }) => {
    const app = document.querySelector('[data-demo-zoom]') as HTMLElement | null;
    if (!app) return;
    app.classList.remove(`${stage}-zooming`);
    app.style.transform = app.dataset.demoOrig ?? '';
    app.style.transformOrigin = '';
    delete app.dataset.demoZoom; delete app.dataset.demoS; delete app.dataset.demoTx; delete app.dataset.demoTy; delete app.dataset.demoOrig;
  }, { stage: STAGE });
}

/** A held pause, so the viewer can read what just happened. Resist the urge to skip these. */
export async function beat(page: Page, ms = 900): Promise<void> {
  await wait(page, ms);
}

/**
 * Keep dev-only tools out of the video: react-grab, the React/TanStack/Redux devtools panels,
 * Vercel toolbar, and anything you add. Matching scripts get an empty ES module instead of a
 * network error, so a dynamic `import()` of them resolves quietly (no unhandled rejection in
 * the console); other matching requests are aborted. Call it before the first page.goto.
 * Returns the URLs it blocked, to assert on or log.
 */
export async function blockDevOverlays(page: Page, extra: RegExp[] = []): Promise<string[]> {
  const blocked: string[] = [];
  // react-grab also honours this flag, in case it arrives some other way (a bundled import).
  await page.context().addInitScript(() => { (window as any).__REACT_GRAB_DISABLED__ = true; });
  const patterns = [/react-grab/, /@react-grab\//, /react-scan/, /@vercel\/toolbar/, /react-query-devtools/, ...extra];
  await page.context().route(url => patterns.some(p => p.test(url.href)), route => {
    blocked.push(route.request().url());
    const type = route.request().resourceType();
    if (type === 'script' || /\.(m?js|tsx?)(\?|$)/.test(route.request().url())) {
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: 'export {};\n' });
    }
    return route.abort('blockedbyclient');
  });
  return blocked;
}
