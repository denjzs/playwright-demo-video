import type { Page } from '@playwright/test';

/**
 * The camera: the three things Playwright won't give you.
 *
 *  - A cursor. Playwright dispatches synthetic events and never moves the real pointer,
 *    so a raw recording shows buttons clicking themselves. We draw one.
 *  - A zoom. We scale the page in the DOM rather than cropping the video in post, so
 *    text stays sharp at any zoom level.
 *  - A narrator. Coach-mark captions, so the viewer knows what they're looking at.
 *
 * The cursor, caption and spotlight live on <html>, outside the element we scale.
 * Otherwise the zoom would drag them along with the page.
 *
 * The layers survive navigation: every helper re-mounts them if a page load removed them,
 * and the cursor comes back where it was.
 */

const STAGE = '__demo';
const EASE = 'cubic-bezier(.22,.61,.36,1)';
const ZOOM_MS = 850;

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
  /** Where the caption sits. */
  captionPosition?: 'bottom' | 'top';
}

interface PageState { opts: Required<CameraOptions>; x: number; y: number }
const STATE = new WeakMap<Page, PageState>();

function css(o: Required<CameraOptions>): string {
  const edge = o.captionPosition === 'top' ? 'top: 44px;' : 'bottom: 44px;';
  return `
    :root { --demo-accent: ${o.accent}; }
    #${STAGE}-cursor {
      position: fixed; top: 0; left: 0; z-index: 2147483647;
      width: 26px; height: 26px; margin: -13px 0 0 -13px;
      border-radius: 50%; pointer-events: none;
      background: color-mix(in srgb, var(--demo-accent) 30%, transparent);
      border: 2.5px solid var(--demo-accent);
      box-shadow: 0 2px 12px rgba(17,17,20,.3);
      transition: opacity .3s ease;
      will-change: transform;
    }
    #${STAGE}-cursor.__away { opacity: 0; }
    #${STAGE}-cursor.__click::after {
      content: ''; position: absolute; inset: -2.5px; border-radius: 50%;
      animation: ${STAGE}-ripple .45s ease-out;
    }
    @keyframes ${STAGE}-ripple {
      0%   { box-shadow: 0 0 0 0 color-mix(in srgb, var(--demo-accent) 55%, transparent); }
      100% { box-shadow: 0 0 0 26px transparent; }
    }
    #${STAGE}-cap {
      position: fixed; left: 50%; ${edge} z-index: 2147483647;
      transform: translate(-50%, 14px);
      box-sizing: border-box; width: max-content; max-width: min(460px, calc(100vw - 32px));
      padding: 18px 20px;
      border-radius: 14px; pointer-events: none; text-align: left;
      background: #fff; color: #14141F; border: 1px solid #E6E4EF;
      box-shadow: 0 18px 44px rgba(20,16,40,.24);
      font-family: ${o.font};
      opacity: 0; transition: opacity .35s ease, transform .35s ease;
    }
    #${STAGE}-cap.__on { opacity: 1; transform: translate(-50%, 0); }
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
    ${o.root}.${STAGE}-zooming { transition: transform ${ZOOM_MS}ms cubic-bezier(.4,0,.2,1); }
  `;
}

async function inject(page: Page, s: PageState): Promise<void> {
  await page.evaluate(({ stage, style, x, y }) => {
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
      if (id === 'cursor') el.style.transform = `translate(${x}px, ${y}px)`;
      document.documentElement.appendChild(el);
    }
  }, { stage: STAGE, style: css(s.opts), x: s.x, y: s.y });
}

export async function mountCursor(page: Page, opts: CameraOptions = {}): Promise<void> {
  // viewportSize() is null without viewport emulation (DEMO_SCALE > 1): ask the page.
  const vp = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const prev = STATE.get(page);
  const s: PageState = {
    opts: {
      accent: opts.accent ?? '#6C5CE7',
      font: opts.font ?? 'Inter, ui-sans-serif, system-ui, sans-serif',
      root: opts.root ?? 'body',
      captionPosition: opts.captionPosition ?? 'bottom',
    },
    x: prev?.x ?? vp.width / 2,
    y: prev?.y ?? vp.height / 2,
  };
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

/** Show a coach-mark caption and hold it for `hold` ms. Pass `null` to hide it. */
export async function say(page: Page, coach: Coach | null, hold = 0): Promise<void> {
  await ensure(page);
  await page.evaluate(({ stage, coach }) => {
    const cap = document.getElementById(`${stage}-cap`);
    if (!cap) return;
    if (coach === null) { cap.classList.remove('__on'); return; }
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\*(.+?)\*/g, '<b>$1</b>');
    cap.innerHTML =
      (coach.step ? `<span class="__eyebrow">${esc(coach.step)}</span>` : '') +
      `<span class="__title">${esc(coach.title)}</span>` +
      (coach.note ? `<span class="__note">${esc(coach.note)}</span>` : '');
    cap.classList.add('__on');
  }, { stage: STAGE, coach });
  await page.waitForTimeout(hold || 400);
}

/** Ring an element and dim everything else. Pass `null` to clear it. */
export async function spotlight(page: Page, selector: string | null): Promise<void> {
  await ensure(page);
  if (selector === null) {
    await page.evaluate(({ stage }) => document.getElementById(`${stage}-spot`)?.classList.remove('__on'), { stage: STAGE });
    await page.waitForTimeout(400);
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
  await page.waitForTimeout(500);
}

/**
 * Resolve a selector fast: a typo should fail in seconds, not eat the whole test timeout.
 * Scrolls the element into view first, so the cursor goes where the click will land
 * (Playwright would scroll on click anyway, after the cursor already went off-screen).
 */
async function boxOf(page: Page, selector: string) {
  const el = page.locator(selector).first();
  await el.waitFor({ state: 'visible', timeout: 8000 });
  if (!(await isZoomed(page))) await el.scrollIntoViewIfNeeded({ timeout: 8000 });
  const b = await el.boundingBox();
  if (!b) throw new Error(`no bounding box for ${selector}`);
  return b;
}

async function isZoomed(page: Page): Promise<boolean> {
  const root = STATE.get(page)?.opts.root ?? 'body';
  return page.evaluate(r => !!(document.querySelector(r) as HTMLElement | null)?.dataset.demoZoom, root);
}

/** Move the drawn cursor along a slight arc; longer moves take a little longer, like a hand. */
async function moveCursor(page: Page, s: PageState, x: number, y: number): Promise<void> {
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
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      const px = (1 - t) ** 2 * from.x + 2 * (1 - t) * t * cx + t ** 2 * to.x;
      const py = (1 - t) ** 2 * from.y + 2 * (1 - t) * t * cy + t ** 2 * to.y;
      frames.push({ transform: `translate(${px}px, ${py}px)` });
    }
    el.style.transform = `translate(${to.x}px, ${to.y}px)`;
    el.animate(frames, { duration: ms, easing: ease });
  }, { stage: STAGE, from: { x: s.x, y: s.y }, to: { x, y }, ms, ease: EASE });
  s.x = x; s.y = y;
  await page.waitForTimeout(ms + 70);
}

/** Ease the cursor to the centre of an element. */
export async function glideTo(page: Page, selector: string): Promise<void> {
  const s = await ensure(page);
  const box = await boxOf(page, selector);
  if (s) await moveCursor(page, s, box.x + box.width / 2, box.y + box.height / 2);
}

/**
 * Glide to an element, rest on it for `dwell` ms (people look before they click),
 * show a click ripple, then really click it.
 */
export async function glideAndClick(page: Page, selector: string, dwell = 350): Promise<void> {
  await glideTo(page, selector);
  await page.waitForTimeout(dwell);
  await page.evaluate(({ stage }) => {
    const el = document.getElementById(`${stage}-cursor`);
    if (!el) return;
    el.classList.remove('__click');
    void el.offsetWidth;
    el.classList.add('__click');
  }, { stage: STAGE });
  await page.waitForTimeout(180);
  await page.locator(selector).first().click();
  await page.waitForTimeout(450);
}

/**
 * Type into the focused element at a human pace: uneven gaps between keys and a short
 * pause after a word or a sentence. `delay` is the average gap in ms.
 */
export async function typeHuman(page: Page, text: string, delay = 70): Promise<void> {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647); // deterministic: re-records match
  for (const ch of text) {
    await page.keyboard.type(ch);
    let gap = delay * (0.55 + rnd() * 0.9);
    if (ch === ' ') gap += delay * 0.6;
    if (/[.,!?@]/.test(ch)) gap += delay * 2.2;
    await page.waitForTimeout(Math.round(gap));
  }
}

/** Glide to an input, click it and type at a human pace. */
export async function glideAndType(page: Page, selector: string, text: string, delay = 70): Promise<void> {
  await glideAndClick(page, selector);
  await typeHuman(page, text, delay);
  await page.waitForTimeout(300);
}

/**
 * Zoom toward an element. The DOM is scaled, not the video, so text stays crisp.
 *
 * The element is centred when it fits on screen at that scale; when it doesn't (a full-width
 * field on a phone), its start edge stays visible, which is where the typing happens. The page
 * never slides past its own edges, and it works on a scrolled page. The cursor rides along,
 * so it still points at the same thing.
 */
export async function zoomTo(page: Page, selector: string, scale = 1.5): Promise<void> {
  const s = await ensure(page);
  const box = await boxOf(page, selector);
  // A caret that leaves the screen makes Chromium scroll the page sideways to follow it,
  // which yanks the zoomed page. Multi-line fields therefore never zoom wider than the screen.
  const multiline = await page.locator(selector).first()
    .evaluate(el => el.matches('textarea, [contenteditable=""], [contenteditable="true"]'));
  const cur = await page.evaluate(({ root, stage, box, wanted, multiline, cursor, ms }) => {
    const app = document.querySelector(root) as HTMLElement | null;
    if (!app) return null;
    const vw = window.innerWidth, vh = window.innerHeight, m = 16;
    const scale = multiline ? Math.max(1, Math.min(wanted, (vw - 2 * m) / box.width)) : wanted;
    const oldS = Number(app.dataset.demoS ?? 1), oldTx = Number(app.dataset.demoTx ?? 0), oldTy = Number(app.dataset.demoTy ?? 0);
    const r = app.getBoundingClientRect();
    // Untransformed position of the root on screen, and the target in root coordinates.
    const L0 = r.left - oldTx, T0 = r.top - oldTy;
    const W = r.width / oldS, H = r.height / oldS;
    const ex = (box.x - r.left) / oldS, ey = (box.y - r.top) / oldS;
    const ew = box.width / oldS, eh = box.height / oldS;
    const place = (size: number, view: number) => (size * scale <= view - 2 * m ? (view - size * scale) / 2 : m);
    let tx = place(ew, vw) - L0 - scale * ex;
    let ty = place(eh, vh) - T0 - scale * ey;
    // Keep the page covering the viewport: no empty band beside a zoomed page.
    const clamp = (t: number, o: number, size: number, view: number) =>
      size * scale >= view ? Math.min(-o, Math.max(view - o - size * scale, t)) : t;
    tx = clamp(tx, L0, W, vw);
    ty = clamp(ty, T0, H, vh);
    // Where the cursor's page point lands after the zoom.
    const px = (cursor.x - r.left) / oldS, py = (cursor.y - r.top) / oldS;
    const next = { x: L0 + tx + scale * px, y: T0 + ty + scale * py };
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
    return next;
  }, { root: s?.opts.root ?? 'body', stage: STAGE, box, wanted: scale, multiline, cursor: { x: s?.x ?? 0, y: s?.y ?? 0 }, ms: ZOOM_MS });
  if (s && cur) { s.x = cur.x; s.y = cur.y; }
  await page.waitForTimeout(ZOOM_MS + 100);
}

export async function zoomOut(page: Page): Promise<void> {
  const s = await ensure(page);
  const cur = await page.evaluate(({ root, stage, cursor, ms }) => {
    const app = document.querySelector(root) as HTMLElement | null;
    if (!app?.dataset.demoZoom) return null;
    const oldS = Number(app.dataset.demoS ?? 1), oldTx = Number(app.dataset.demoTx ?? 0), oldTy = Number(app.dataset.demoTy ?? 0);
    const r = app.getBoundingClientRect();
    const L0 = r.left - oldTx, T0 = r.top - oldTy;
    const next = { x: L0 + (cursor.x - r.left) / oldS, y: T0 + (cursor.y - r.top) / oldS };
    app.style.transform = 'translate(0px, 0px) scale(1)';
    const c = document.getElementById(`${stage}-cursor`);
    if (c) {
      c.animate([{ transform: c.style.transform }, { transform: `translate(${next.x}px, ${next.y}px)` }],
        { duration: ms, easing: 'cubic-bezier(.4,0,.2,1)' });
      c.style.transform = `translate(${next.x}px, ${next.y}px)`;
    }
    return next;
  }, { root: s?.opts.root ?? 'body', stage: STAGE, cursor: { x: s?.x ?? 0, y: s?.y ?? 0 }, ms: ZOOM_MS });
  if (s && cur) { s.x = cur.x; s.y = cur.y; }
  await page.waitForTimeout(ZOOM_MS + 100);
  // Drop the identity transform too: any transform makes the root a containing block for
  // position:fixed children, which breaks the app's own modals and bottom sheets.
  await page.evaluate(({ root, stage }) => {
    const app = document.querySelector(root) as HTMLElement | null;
    if (!app) return;
    app.classList.remove(`${stage}-zooming`);
    app.style.transform = '';
    app.style.transformOrigin = '';
    delete app.dataset.demoZoom; delete app.dataset.demoS; delete app.dataset.demoTx; delete app.dataset.demoTy;
  }, { root: s?.opts.root ?? 'body', stage: STAGE });
}

/** A held pause, so the viewer can read what just happened. Resist the urge to skip these. */
export async function beat(page: Page, ms = 900): Promise<void> {
  await page.waitForTimeout(ms);
}
