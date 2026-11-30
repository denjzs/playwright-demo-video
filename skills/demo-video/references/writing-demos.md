# Writing demos

## Helpers

From `e2e/demo/camera.ts` and `e2e/demo/timeline.ts`. Every `sel` is a CSS selector or a Playwright `Locator` (`page.getByRole(...)`, `row.getByRole('checkbox')`); the first match is used:

| Helper | Does | Note |
|---|---|---|
| `mountCursor(page, opts?)` | Draws the cursor, caption, spotlight, address bar and badge layers, and starts slow-motion capture | Call first; nothing is visible without it. `opts`: `accent`, `font`, `root`, `captionPosition` (`auto` default: bottom at >= 900 CSS px wide, top on phones; `top`; `bottom`), `cursor` (`finger` \| `arrow` \| `dot`, default `DEMO_CURSOR` or `finger`), `addressBar`, `addressHost`, `roleBadge`, `sceneCards`, `scanScene` (defaults from the switches below). The layers survive a page load: an init script mounts them again before the first paint, with the cursor where it was |
| `glideTo(page, sel)` | Eases the cursor to an element | Scrolls it into view first; moves on a slight arc, longer moves take longer |
| `glideToPoint(page, x, y)` | Eases the cursor to a viewport point (CSS px; negative = from the right/bottom edge) | Parks the finger off the text the next zoom shows; the caption focus does not change |
| `glideAndClick(page, sel, dwell = 350)` | Glides, rests on the target for `dwell` ms, taps, really clicks | |
| `tap(page)` | The tap animation alone: finger press + ripple at the tip | |
| `glideAndType(page, sel, text, delay = 70)` | Glides, clicks, types at a human pace | |
| `typeHuman(page, text, delay = 70)` | Types into the focused element with uneven gaps and pauses after words | Deterministic, so re-records match. A finger cursor lifts off while the keyboard types |
| `zoomTo(page, sel, scale = 1.5)` | Zooms toward an element (in the DOM, so it stays sharp) | Centres the element if it fits, else keeps its start edge on screen; never shows past the page edges; works on a scrolled page; the cursor rides along. A target inside a `position: fixed` layer (an app modal) zooms that layer instead of the root. On an input, textarea or contenteditable the caret camera pans to keep the caret on screen; any scale works |
| `zoomOut(page)` | Back to 1× | |
| `say(page, coach, hold)` | Coach-mark caption `{ step?, title, note? }` | `*term*` → accent-coloured key term; `null` hides it. Keeps clear of the last glide or zoom target and of the page titles (visible h1/h2, `role=heading` level 1-2, where they will be after a running zoom): preferred edge, else the other edge, else just below the title; with no free place the target wins and it covers as few titles as possible (an h1 counts 3). It moves (fade out, fade in) at `say`, `glideTo`, `zoomTo` and `zoomOut`. `DEMO_DEBUG=1` logs each decision. Wider and larger at >= 1200 CSS px |
| `spotlight(page, sel)` | Rings the element and dims the rest | `null` clears it |
| `beat(page, ms)` / `wait(page, ms)` | A held pause, in output time | Scales with `DEMO_SLOWMO`. Never use `page.waitForTimeout` in a spec |
| `scrollPageTo(page, top, ms = 650)` | Smooth page scroll on the animation clock | Use it instead of `window.scrollTo({ behavior: 'smooth' })`, which does not slow down with slow-motion capture |
| `sceneCard(page, card, { hold = 2000, during?, instant? })` | Full-screen title card `{ headline, sub?, kicker?, icon? }` (`phone` \| `desktop` \| `none`) in the accent colour and font | Fades in, holds `hold` ms (output time), fades out. `during` runs while it covers the screen (navigate, sign in, `setRole`); a card up at a navigation is mounted again before the next document paints, so the load never shows. `instant`: up at once (the opening card: `beat(page, 700)` then `cue` inside `during`, since `cue` keeps 0.4 s of wall time before its mark and the video lags the page; 250 left 4 black frames). Off with `DEMO_SCENE_CARDS=0` (then only `during` runs) |
| `setRole(page, role, detail?)` | Role badge: a small dark pill, `Tenant · not logged in` | Stays up across navigations until the next call; `null` hides it. Sits in a corner free of the last glide/zoom target, the caption and page content (images, controls, links, text that is on top there); with no free corner it shrinks to its dot (`.__mini`), with no room for that it fades out. The page checks again on the next frame after any DOM change, scroll or zoom end, so content that appears later (an upload thumbnail) pushes it away. Off with `DEMO_ROLE_BADGE=0` |
| `scanScene(page, { image, link, qrBox?, surface?, hint?, label?, action? })` | A phone camera scanning a printed QR label: the label comes closer, the viewfinder locks on the code, a scan line sweeps, a chip shows `addressText(link)`, the finger taps it | Then `goto(link)` yourself. `prepareScan` (still view, mount it under the opening card) + `playScan` (motion and tap) when a card opens the video. Covers the address bar (it is the camera app). Off with `DEMO_SCAN_SCENE=0` |
| `addressText(url, host?)` / `LAYER` / `features(page)` | The address bar text for a URL; the layer selectors (`LAYER.bar`, `.badge`, `.card`, `.cap`); which switches are on | Assert `expect(page.locator(LAYER.bar)).toHaveText(addressText(page.url(), HOST))` after each navigation |
| `blockDevOverlays(page, extra?)` | Keeps react-grab, react-scan, Vercel toolbar, react-query devtools (and `extra` patterns) out of the video | Call before the first `goto`. Scripts get an empty module, so a dynamic `import()` resolves with no console error. Returns the blocked URLs |
| `cue(name, t0)` / `cut(name, t0)` | Mark where the demo starts and ends | The render keeps only what's between them |
| `shot(target, name)` | PNG straight into the media folder | For state, not motion |
| `selectRange(page, sel, from, to)` (`select.ts`) | Selects a run of elements as text | For `role="button"` spans that don't drag-select |
| `snapshot(read)` / `assertRestored(read, before)` (`restore.ts`) | Prove the demo left the data as it found it | |

## The traps

These cost hours the first time.

1. **Playwright has no cursor.** It dispatches synthetic events and never moves the OS pointer, so a raw recording shows clicks happening by themselves. That's also why Screen Studio-style auto-zoom can't work on a Playwright run: it keys off real clicks it never sees. `mountCursor` draws one.
2. **Zoom `body`, not your app shell.** If the shell already carries a transform (responsive scaling, some layout libraries), the framework overwrites yours on the next render and the zoom silently does nothing. The overlays live on `<html>`, above the scaled element, so they don't ride the zoom.
3. **Some things don't drag-select.** Elements rendered as `role="button"` spans ignore a mouse drag. `selectRange` builds a DOM Range and dispatches `mouseup`; an app that reads `window.getSelection()` sees a real selection.
4. **Recording starts when the browser does.** Every raw clip opens with the page loading. Call `cue()` the moment the demo really begins; the render cuts everything before it.
5. **Dev overlays end up in the video.** Dev builds often load a toolbar (react-grab, devtools, Vite error overlay) that sits over buttons and intercepts clicks. Call `blockDevOverlays(page)` before the first `goto`. A plain `route.abort()` works too, but a dynamic `import()` of the aborted module then logs an unhandled "Failed to fetch dynamically imported module" error.
6. **Phone viewports record soft.** Playwright records at CSS-pixel size under its viewport emulation, so a 430x932 viewport gives a 430-px clip whatever `deviceScaleFactor` says. Set `DEMO_SCALE=2` (see setup.md).
7. **A zoomed field scrolls the page sideways.** The scaled page overflows the viewport (a 430-px phone page at 1.6x is 688 px wide), so when the caret of a field leaves the screen Chromium scrolls the whole document to reveal it, and the zoom is yanked sideways. `overflow: hidden` or `clip` on html/body does not stop this (the viewport still scrolls programmatically). `zoomTo` on an editable target therefore runs a caret camera: it pans the zoom (a smooth transform transition) to keep the caret on screen before the browser needs to reveal it, and undoes any page or ancestor scroll in the same frame. `DEMO_DEBUG=1` logs the proof.
8. **Playwright records at 25 fps.** Its screencast recorder writes 25 frames per second at most, so a 60 fps render of a normal run just repeats frames. Slow-motion capture (`DEMO_SLOWMO`, default 2.4) records the run 2.4 times slower: CDP `Animation.setPlaybackRate(1/2.4)` slows every CSS animation, transition and Web Animation (the app's and the camera's), every camera wait is 2.4 times longer, and the render plays it back at 60 fps. Not slowed: the app's JS timers and requestAnimationFrame loops that read `performance.now()`, and native smooth scroll (use `scrollPageTo`). `page.clock` is not used, because faking timers can break app polling and auth refresh. A slow API call becomes 2.4 times shorter in the video, which is usually a bonus.
9. **A transformed root swallows the app's modals.** A transform on `body` makes it the containing block of every `position: fixed` child, so a modal opened on a scrolled page jumps up by the scroll offset (off screen) while zoomed. `zoomTo` on a target inside a fixed layer scales that layer, and `zoomOut` removes the transform from the root again. Still zoom out before a click that opens a modal.
10. **Captions cover the thing you show.** At the top on a phone they hide the page header and status badges; at the top on a desktop they hide the app header. `captionPosition: 'auto'` puts them at the bottom centre on wide viewports, and every caption moves to the other edge when it would cover the current glide or zoom target.
11. **Native `<select>` popups never show.** The OS draws them, not the page, so they are not in the screencast. Glide to the select, `tap()`, then `selectOption()`, and name the choice in the caption.
12. **A collapsed sidebar group is "visible".** Its links stay in the DOM clipped to height 0: Playwright reports them visible, and a click waits forever. Check with `elementFromPoint` and open the group first.
13. **A typo shouldn't cost two minutes.** Helpers resolve selectors with an 8 s timeout, so a wrong selector fails fast instead of eating the 120 s test timeout.
14. **A finger left on a button rides along the next zoom.** After the tap that opens a sheet or modal, the cursor sits over it; zoom the sheet and the finger lands on one of its options, which reads as a second tap. Park it first with `glideToPoint` over empty page.
15. **Too much zoom cuts wrapped or wide content.** A long reference that wraps, or a card wider than the screen at the chosen scale, loses its middle or right edge. Compute the scale from bounding boxes so the whole block fits the width, zoom the whole card (so the caption avoids it too), and assert afterwards that every element the caption talks about is inside the viewport.
16. **Dates change between re-records.** Headless Chromium is `en-US` in the machine's zone. Pin `DEMO_LOCALE` / `DEMO_TIMEZONE` (`en-GB` gives 24 h, "30 Nov 2026, 11:49"; `en-MY` / `en-SG` give the same date with "am"). A date that stays US-style was formatted with the app's own language setting, not the browser locale: fix the app, not the demo. Assert the format in the spec.
17. **A new tab is a second video.** Playwright records one file per page, so a PDF or link opened in a new tab is lost from the story. Render the file to an image (page 1 of a PDF) and show it in an overlay in the same page, as a fixed layer you can zoom.
18. **Weak accessible names.** Real apps repeat names (every row checkbox "Select row", two "Search..." boxes) or leave icon buttons unnamed. Scope the locator to its row or region (`row.getByRole('button')`), pick `.first()`/`.last()` on purpose, and report the gap to the app's owners.
19. **Viewers lose track of where they are.** A story that jumps between apps or people (a public form on a phone, then an admin app, then back) confuses viewers: Playwright records no browser chrome and nothing says who holds the device. Give every change of app or person a `sceneCard`, keep a `setRole` badge up, and leave the address bar on (it shows the real path). When the story starts from a printed QR code or link, show the scan (`scanScene`) before the page opens.
20. **The page saves state too late on navigation.** Chromium starts the next document before the old one's `pagehide`/`unload` handlers run, so a value written there never arrives. The layers keep their state in `window.name` all the time (every 50 ms and before a card's `during`), and the init script reads it.
21. **Moving text that strobes looks doubled.** A 60 fps render of 75 captured frames per second (`DEMO_SLOWMO=3`) drops every 5th frame: in a caret-camera pan every 4th step is twice as long (measured 14, 14, 22, 37 px), and the eye sees the text twice. Keep 25 x S = 60 (S = 2.4: frame for frame) and calm pans (the caret camera eases over 720 ms). Prove it per frame: each MP4 frame equals one captured webm frame (no blend, no drop), and the phase-correlation step per frame has no 0 or 2x steps. Playwright's recorder still adds some jitter (it samples a ~30 fps screencast at 25 fps).
22. **Overlays cover the page title.** A top caption on a phone sits exactly where the page heading is, and a corner badge lands on a thumbnail or a button. The caption avoids visible h1/h2 titles and the badge avoids any content; assert both in the spec on the screens that matter (caption box vs the title box after `say`; a requestAnimationFrame watcher for the badge over content that appears later).

## Story context: address bar, role badge, scene cards, scan

Switches (env, default on; `0` turns one off; `mountCursor` options override them):

| Env | Option | What |
|---|---|---|
| `DEMO_ADDRESS_BAR` | `addressBar` | A 40 px fake browser URL bar at the top with a lock and `addressText(location)`: host (or `DEMO_ADDRESS_HOST` / `addressHost`, e.g. `example.app`) + path, segments over 12 characters cut to 4 + `…` (tokens). It follows pushState navigations. The page is pushed down (`padding-top` on `<html>`), and the app's fixed/sticky layers at `top: 0` (headers, modal backdrops) get `top: 40px`, so nothing hides under it. Zooms, the caret camera, scroll-into-view and top captions keep below it |
| `DEMO_ROLE_BADGE` | `roleBadge` | `setRole` badge |
| `DEMO_SCENE_CARDS` | `sceneCards` | `sceneCard` cards |
| `DEMO_SCAN_SCENE` | `scanScene` | `scanScene` |

A story across apps:

```ts
await page.setContent('<body style="margin:0;background:#0B0D12"></body>'); // a page for the opening card and the scan
await mountCursor(page, { accent, font, addressHost: 'example.app' });
await sceneCard(page, { headline: 'On the customer’s phone', sub: 'Scans the QR sticker' }, {
  instant: true,
  during: async () => { await beat(page, 700); await cue(NAME, t0); await prepareScan(page, { image: labelPng, link }); await setRole(page, 'Customer', 'not logged in'); },
});
await playScan(page);
await page.goto(link);
// ...
await sceneCard(page, { headline: 'In the office', sub: 'The manager opens the order', icon: 'desktop' }, {
  during: async () => { await signIn(page); await page.goto('/orders/42'); await setRole(page, 'Manager', 'admin app'); },
});
```

Render the real label (the app's label PDF or PNG endpoint, cropped to one label) rather than drawing one, and pass `qrBox` so the viewfinder locks on the code.

## A demo that edits real data must put it back

```ts
import { assertRestored, snapshot } from './restore';

const read = () => page.evaluate(() => fetch('/api/projects/42').then(r => r.json()))
  .then(p => ({ items: p.items, title: p.title }));   // only what an edit can change

const before = await snapshot(read);   // BEFORE the first edit
await cue('rename-project', t0);
// …the demo…
await cut('rename-project', t0);       // the demo ends here; the rest is trimmed off
await page.keyboard.press('Meta+z');   // undo your own edit
await assertRestored(read, before);    // fails the run if the data didn't come back
```

Without this, every recording quietly erodes the project you record against.

Undo in `test.afterEach`, so a failed run puts the data back too. Never click an action that breaks data another demo depends on (regenerate a token, delete a shared record).

## Captions say only what is true

Build caption facts from the run (the reference from the page, counts from the API, mail subjects from the mail log), and assert in the spec every state a caption claims. A green run then means the video is true.

## Checking the render

Per-frame difference proves real 60 fps motion better than looking: during a cursor glide or zoom, every frame should differ from the one before.

```bash
ffmpeg -hide_banner -ss <t> -t 2 -i demo-out/media/<name>.mp4 \
  -vf "tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YMAX" -an -f null - 2>&1 \
  | sed -nE 's/.*YMAX=([0-9]+).*/\1/p'
```

Static frames show 2-20, motion 30 and up. Expect 30 or more consecutive changed frames in a glide; a pattern of 2-3 changed then repeats means slow-motion capture was off or the render fps is wrong.

## One account, one project

Record every demo against the same seeded account and project, so your docs read as one product rather than ten screenshots from ten sessions. Put its id in `.env.local` and read it in your specs.
