# Setup

## Requirements

- Node 18+ and `@playwright/test` (`npm i -D @playwright/test && npx playwright install chromium`)
- `ffmpeg` (macOS `brew install ffmpeg`, Ubuntu `sudo apt install ffmpeg`)
- `bc` (preinstalled on macOS and most Linux)

## Files

| File | Edit? | What |
|---|---|---|
| `e2e/demo/camera.ts` | No | Cursor, zoom, captions, spotlight. Pass colours and fonts via `mountCursor(page, { accent, font })` |
| `e2e/demo/timeline.ts` | No | `cue`, `cut`, `shot` |
| `e2e/demo/restore.ts` | No | `snapshot` and `assertRestored`; you supply the `read` function |
| `e2e/demo/select.ts` | No | `selectRange` |
| `e2e/demo/auth.setup.ts` | **Yes** | Your login form's selectors. The one file you almost always change |
| `e2e/demo/todomvc.public.ts` | Delete later | The smoke-test demo |
| `playwright.demo.config.ts` | Maybe | Viewport and projects. The rest is driven by env |
| `scripts/render-demo.sh` | No | webm → MP4 (+ GIF) |
| `scripts/add-music.sh` | No | A music bed, from a file or the Mubert API |

## Environment

Put these in `.env.local` (read by the config, so no dotenv needed):

| Var | Default | |
|---|---|---|
| `DEMO_BASE_URL` | `http://localhost:3000` | Your app, local or staging |
| `DEMO_DEV_COMMAND` | none | e.g. `npm run dev`; started if not running |
| `DEMO_EMAIL` / `DEMO_PASSWORD` | none | A real demo account. Never commit these |
| `DEMO_LOGIN_PATH` | `/login` | |
| `DEMO_MEDIA_DIR` | `demo-out/media` | e.g. `public/docs-media`, so assets land where your site serves them |
| `DEMO_WIDTH` / `DEMO_HEIGHT` | `1280` / `800` | Use `1080`/`1920` for vertical (9:16) social clips, `430`/`932` for a phone |
| `DEMO_SCALE` | `1` | `2` records every device pixel (Chromium renders at 2x via `--force-device-scale-factor`, no viewport emulation). Use it for phone viewports |
| `DEMO_DESKTOP_WIDTH` / `DEMO_DESKTOP_HEIGHT` | `1920` / `1080` | CSS size of the `desktop` project (`*.desktop.ts` specs), next to the env-sized `demos` project |
| `DEMO_DESKTOP_SCALE` | `4/3` | Device pixels per CSS pixel for the `desktop` project: 1920x1080 CSS records 2560x1440, so 1.5x zooms stay sharp. `1` records 1920x1080 under viewport emulation. Render with `DEMO_OUT_WIDTH=2560` |
| `DEMO_LOCALE` / `DEMO_TIMEZONE` | browser default (headless: `en-US`, the machine's zone) | e.g. `en-GB` / `Asia/Kuala_Lumpur`: pins how the app formats dates and times on screen, the same on every re-record |
| `DEMO_OUT_WIDTH` | `1280` | Max MP4 width in `render-demo.sh`; it never upscales |
| `DEMO_SLOWMO` | `2.4` | Slow-motion capture factor S. The run is recorded S times slower and `render-demo.sh` plays it back S times faster: Playwright's 25 fps recorder then gives 25*S real frames per output second. 2.4 gives exactly 60, rendered frame for frame (`setpts=N/(60*TB)`). Other values are resampled: 3 gives 75, so every 5th frame is dropped and every 4th step of a pan is double (moving text strobes and reads as doubled). `1` turns it off (25 fps, frames repeat). The run takes S times longer; the test timeout scales with it |
| `DEMO_FPS` | `60` | Output frame rate of `render-demo.sh` |
| `DEMO_CURSOR` | `finger` | `finger` (pointing hand, tap = press + ripple at the fingertip), `arrow` or `dot`. The `cursor` option of `mountCursor` wins |
| `DEMO_RAW_DIR` | `demo-out/raw` | Where Playwright writes the captures and `render-demo.sh` reads them. Every run empties it, so two agents recording in one checkout each set their own (e.g. `demo-out/raw-<name>`) |
| `DEMO_ADDRESS_BAR` / `DEMO_ADDRESS_HOST` | on / the real host | Fake browser URL bar with the real path (`0` = off); the host it shows, e.g. `example.app`. See writing-demos.md, Story context |
| `DEMO_ROLE_BADGE` / `DEMO_SCENE_CARDS` / `DEMO_SCAN_SCENE` | on | `setRole` badge, `sceneCard` title cards, `scanScene` QR scan (`0` = off: the helpers do nothing, a card still runs its `during`) |
| `DEMO_DEBUG` | unset | `1` logs the caret camera's proof after each zoomed typing: browser scrolls undone and the largest page offset seen at paint (should be 0) |

## .gitignore

```
demo-out/
e2e/demo/.auth/
```

The saved session in `.auth/` is a credential, and raw captures are large.

## CI

Demos are regular Playwright tests, so they run in CI. A scheduled job that re-records and opens a PR when a clip changes keeps your docs honest automatically.
