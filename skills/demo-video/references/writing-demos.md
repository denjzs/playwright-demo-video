# Writing demos

## Helpers

From `e2e/demo/camera.ts` and `e2e/demo/timeline.ts`. Every `sel` is a CSS selector or a Playwright `Locator` (`page.getByRole(...)`, `row.getByRole('checkbox')`); the first match is used:

| Helper | Does | Note |
|---|---|---|
| `mountCursor(page, opts?)` | Draws the cursor, caption and spotlight layers, and starts slow-motion capture | Call first; nothing is visible without it. `opts`: `accent`, `font`, `root`, `captionPosition` (`auto` default: bottom at >= 900 CSS px wide, top on phones; `top`; `bottom`), `cursor` (`finger` \| `arrow` \| `dot`, default `DEMO_CURSOR` or `finger`). After a page load the next helper re-mounts the layers, and the cursor comes back where it was |
| `glideTo(page, sel)` | Eases the cursor to an element | Scrolls it into view first; moves on a slight arc, longer moves take longer |
| `glideToPoint(page, x, y)` | Eases the cursor to a viewport point (CSS px; negative = from the right/bottom edge) | Parks the finger off the text the next zoom shows; the caption focus does not change |
| `glideAndClick(page, sel, dwell = 350)` | Glides, rests on the target for `dwell` ms, taps, really clicks | |
| `tap(page)` | The tap animation alone: finger press + ripple at the tip | |
| `glideAndType(page, sel, text, delay = 70)` | Glides, clicks, types at a human pace | |
| `typeHuman(page, text, delay = 70)` | Types into the focused element with uneven gaps and pauses after words | Deterministic, so re-records match. A finger cursor lifts off while the keyboard types |
| `zoomTo(page, sel, scale = 1.5)` | Zooms toward an element (in the DOM, so it stays sharp) | Centres the element if it fits, else keeps its start edge on screen; never shows past the page edges; works on a scrolled page; the cursor rides along. A target inside a `position: fixed` layer (an app modal) zooms that layer instead of the root. On an input, textarea or contenteditable the caret camera pans to keep the caret on screen; any scale works |
| `zoomOut(page)` | Back to 1× | |
| `say(page, coach, hold)` | Coach-mark caption `{ step?, title, note? }` | `*term*` → accent-coloured key term; `null` hides it. A caption that would cover the last glide or zoom target moves to the other edge (fade out, fade in). Wider and larger at >= 1200 CSS px |
| `spotlight(page, sel)` | Rings the element and dims the rest | `null` clears it |
| `beat(page, ms)` / `wait(page, ms)` | A held pause, in output time | Scales with `DEMO_SLOWMO`. Never use `page.waitForTimeout` in a spec |
| `scrollPageTo(page, top, ms = 650)` | Smooth page scroll on the animation clock | Use it instead of `window.scrollTo({ behavior: 'smooth' })`, which does not slow down with slow-motion capture |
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
8. **Playwright records at 25 fps.** Its screencast recorder writes 25 frames per second at most, so a 60 fps render of a normal run just repeats frames. Slow-motion capture (`DEMO_SLOWMO`, default 3) records the run 3 times slower: CDP `Animation.setPlaybackRate(1/3)` slows every CSS animation, transition and Web Animation (the app's and the camera's), every camera wait is 3 times longer, and the render plays it back with `setpts=PTS/3` at 60 fps. Not slowed: the app's JS timers and requestAnimationFrame loops that read `performance.now()`, and native smooth scroll (use `scrollPageTo`). `page.clock` is not used, because faking timers can break app polling and auth refresh. A slow API call becomes 3 times shorter in the video, which is usually a bonus.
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
