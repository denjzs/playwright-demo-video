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
 * The layers survive navigation: every helper re-mounts them if a page load removed them,
 * and the cursor comes back where it was.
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
}

type Box = { x: number; y: number; width: number; height: number };
interface PageState {
  opts: Required<CameraOptions>; x: number; y: number; cdp?: CDPSession;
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

function css(o: Required<CameraOptions>): string {
  const c = CURSORS[o.cursor];
  return `
    :root { --demo-accent: ${o.accent}; }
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
    #${STAGE}-cap.__top { top: 44px; }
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

async function inject(page: Page, s: PageState): Promise<void> {
  await applySlowmo(page, s);
  await page.evaluate(({ stage, style, x, y, hand, edge }) => {
    if (!document.getElementById(`${stage}-style`)) {
      const tag = document.createElement('style');
      tag.id = `${stage}-style`;
      tag.textContent = style;
      document.head.appendChild(tag);
    }
    for (const id of ['cursor', 'cap', 'spot']) {
      if (document.getElementById(`${stage}-${id}`)) continue;
      const el = document.createElement('div');
      el.id = `${stage}-${id}`;
      if (id === 'cursor') {
        el.innerHTML = `<div class="__ripple"></div><div class="__hand">${hand}</div>`;
        el.style.transform = `translate(${x}px, ${y}px)`;
      }
      if (id === 'cap') el.classList.add(edge === 'top' ? '__top' : '__bottom');
      document.documentElement.appendChild(el);
    }
  }, { stage: STAGE, style: css(s.opts), x: s.x, y: s.y, hand: CURSORS[s.opts.cursor].html, edge: s.edge ?? preferredEdge(s, 1280) });
}

export async function mountCursor(page: Page, opts: CameraOptions = {}): Promise<void> {
  // viewportSize() is null without viewport emulation (DEMO_SCALE > 1): ask the page.
  const vp = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const prev = STATE.get(page);
  const envCursor = process.env.DEMO_CURSOR as CursorStyle | undefined;
  const cursor = opts.cursor ?? (envCursor && envCursor in CURSORS ? envCursor : 'finger');
  const s: PageState = {
    opts: {
      accent: opts.accent ?? '#6C5CE7',
      font: opts.font ?? 'Inter, ui-sans-serif, system-ui, sans-serif',
      root: opts.root ?? 'body',
      captionPosition: opts.captionPosition ?? 'auto',
      cursor,
    },
    x: prev?.x ?? vp.width / 2,
    y: prev?.y ?? vp.height / 2,
    cdp: prev?.cdp,
  };
  s.edge = preferredEdge(s, vp.width);
  STATE.set(page, s);
  await inject(page, s);
}

/** Re-mount the layers if a navigation removed them. Every helper calls this first. */
async function ensure(page: Page): Promise<PageState | undefined> {
  const s = STATE.get(page);
  if (!s) return undefined;
  const there = await page.evaluate(stage => !!document.getElementById(`${stage}-cursor`), STAGE).catch(() => true);
  if (!there) await inject(page, s);
  return s;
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
 * Put the caption on its preferred edge, or on the other one if it would cover what the camera
 * is on. A visible caption that has to move fades out and back in on the new edge.
 */
async function placeCaption(page: Page, s: PageState): Promise<void> {
  const r = await page.evaluate(({ stage, focus, pref }) => {
    const cap = document.getElementById(`${stage}-cap`);
    if (!cap) return null;
    const vh = innerHeight, gap = 44, m = 12;
    const h = cap.offsetHeight, w = cap.offsetWidth, left = (innerWidth - w) / 2;
    const rectAt = (e: string) => ({ top: e === 'top' ? gap : vh - gap - h, bottom: e === 'top' ? gap + h : vh - gap });
    const covers = (e: string) => {
      if (!focus || !h) return false;
      const c = rectAt(e);
      return focus.x < left + w + m && focus.x + focus.width > left - m && focus.y < c.bottom + m && focus.y + focus.height > c.top - m;
    };
    const other = pref === 'top' ? 'bottom' : 'top';
    const edge = covers(pref) && !covers(other) ? other : pref;
    const now = cap.classList.contains('__top') ? 'top' : 'bottom';
    return { edge, now, on: cap.classList.contains('__on') };
  }, { stage: STAGE, focus: s.focus ?? null, pref: preferredEdge(s, await page.evaluate(() => innerWidth)) });
  if (!r) return;
  s.edge = r.edge as 'top' | 'bottom';
  if (r.edge === r.now) return;
  if (r.on) {
    await page.evaluate(stage => document.getElementById(`${stage}-cap`)?.classList.remove('__on'), STAGE);
    await wait(page, 380);
  }
  await page.evaluate(({ stage, edge, on }) => {
    const cap = document.getElementById(`${stage}-cap`);
    if (!cap) return;
    cap.style.transition = 'none'; // jump edges while invisible
    cap.classList.toggle('__top', edge === 'top');
    cap.classList.toggle('__bottom', edge !== 'top');
    void cap.offsetWidth;
    cap.style.transition = '';
    if (on) cap.classList.add('__on');
  }, { stage: STAGE, edge: r.edge, on: r.on });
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
    const target = await el.evaluate(n => {
      const r = n.getBoundingClientRect(), m = 24;
      if (r.top >= m && r.bottom <= innerHeight - m) return null;
      return scrollY + r.top - Math.max(m, (innerHeight - r.height) / 2);
    });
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
  const cur = await page.evaluate(({ root, stage, box, scale, cursor, ms, target }) => {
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
    const place = (size: number, view: number) => (size * scale <= view - 2 * m ? (view - size * scale) / 2 : m);
    // Keep the page covering the viewport: no empty band beside a zoomed page.
    const clamp = (t: number, o: number, size: number, view: number) =>
      size * scale >= view ? Math.min(-o, Math.max(view - o - size * scale, t)) : t;
    const tx = clamp(place(ew, vw) - L0 - scale * ex, L0, W, vw);
    const ty = clamp(place(eh, vh) - T0 - scale * ey, T0, H, vh);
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
    const pan = () => {
      unscroll();
      const p = caret();
      if (!p) return;
      const k = Number(app.dataset.demoS), oTx = Number(app.dataset.demoTx), oTy = Number(app.dataset.demoTy);
      const cx = L0 + oTx + k * (ePage.x + p.x), cy = T0 + oTy + k * (ePage.y + p.y);
      const left = 28, right = vw - 56, top = 24, bottom = vh - 24 - k * p.h;
      let tx = oTx, ty = oTy;
      // Keep a lead in front of the caret, so the pan happens in a few calm moves, not per key.
      if (cx > right) tx -= cx - (vw * 0.55);
      else if (cx < left) tx += left + vw * 0.1 - cx;
      if (cy > bottom) ty -= cy - vh * 0.5;
      else if (cy < top) ty += top + vh * 0.2 - cy;
      tx = clamp(tx, L0, W, vw); ty = clamp(ty, T0, H, vh);
      if (Math.abs(tx - oTx) < 1 && Math.abs(ty - oTy) < 1) return;
      app.dataset.demoTx = String(tx); app.dataset.demoTy = String(ty);
      app.style.transition = 'transform 520ms cubic-bezier(.3,.6,.25,1)';
      app.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
      const c = document.getElementById(`${stage}-cursor`);
      const m = c?.style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\)/);
      if (c && m) {
        const to = `translate(${Number(m[1]) + tx - oTx}px, ${Number(m[2]) + ty - oTy}px)`;
        c.animate([{ transform: c.style.transform }, { transform: to }], { duration: 520, easing: 'cubic-bezier(.3,.6,.25,1)' });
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
    target: handle,
  });
  await handle?.dispose();
  const t0 = Date.now();
  if (s && cur) {
    s.x = cur.x; s.y = cur.y; s.focus = cur.focus;
    await placeCaption(page, s); // during the zoom: a caption over the target moves away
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
  if (s && cur) { s.x = cur.x; s.y = cur.y; s.focus = cur.focus ?? undefined; }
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
