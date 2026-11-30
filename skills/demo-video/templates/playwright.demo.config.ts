import fs from 'node:fs';
import path from 'node:path';

import { defineConfig } from '@playwright/test';

// No dotenv dependency: read .env.local ourselves.
for (const line of fs.existsSync('.env.local') ? fs.readFileSync('.env.local', 'utf8').split('\n') : []) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}

/**
 * The demo recorder: separate from your test config, so `npx playwright test` never records.
 * Playwright captures the viewport only: no tabs, no address bar, no window chrome.
 *
 *   *.demo.ts    need a login (run after auth.setup.ts)
 *   *.public.ts  don't (landing pages, docs, public apps)
 *   *.desktop.ts need a login, recorded at a desktop size (the `desktop` project)
 */

const BASE_URL = process.env.DEMO_BASE_URL ?? 'http://localhost:3000';
const SIZE = { width: Number(process.env.DEMO_WIDTH ?? 1280), height: Number(process.env.DEMO_HEIGHT ?? 800) };
// Slow-motion capture (see timeline.ts): the run takes DEMO_SLOWMO times longer.
const SLOWMO = Math.max(1, Number(process.env.DEMO_SLOWMO ?? 2.4)); // 25 fps x 2.4 = 60: one captured frame per output frame
const STATE_PATH = path.join(__dirname, 'e2e/demo/.auth/state.json');
// Dates and times on screen follow the browser locale and time zone (headless Chromium is en-US
// and the machine zone otherwise): pin them so every re-record shows the same formats.
const intl = {
  ...(process.env.DEMO_LOCALE ? { locale: process.env.DEMO_LOCALE } : {}),
  ...(process.env.DEMO_TIMEZONE ? { timezoneId: process.env.DEMO_TIMEZONE } : {}),
};

// Playwright's video is captured at CSS-pixel size under its viewport emulation: a 430x932
// phone viewport gives a 430-px-wide clip whatever deviceScaleFactor or recordVideo.size say.
// DEMO_SCALE=2 makes Chromium itself render at 2x (no viewport emulation, the window is the
// viewport), so the video keeps every device pixel: 860x1864 for that phone. Chromium only.
const SCALE = Number(process.env.DEMO_SCALE ?? 1);
const hidpi = SCALE > 1
  ? {
      viewport: null,
      launchOptions: { args: [`--force-device-scale-factor=${SCALE}`, `--window-size=${SIZE.width},${SIZE.height}`] },
    }
  : {};
const video = { mode: 'on' as const, size: { width: SIZE.width * SCALE, height: SIZE.height * SCALE } };
const shared = { baseURL: BASE_URL, ...intl, ...(SCALE > 1 ? hidpi : { viewport: SIZE, deviceScaleFactor: 2 }) };

// The desktop project: *.desktop.ts specs at a fixed desktop size, next to the env-sized
// `demos` project (a phone, say). DEMO_DESKTOP_SCALE renders more device pixels than CSS
// pixels, so zoomed text stays sharp: 1920x1080 CSS at 4/3 records 2560x1440.
const DESK = { width: Number(process.env.DEMO_DESKTOP_WIDTH ?? 1920), height: Number(process.env.DEMO_DESKTOP_HEIGHT ?? 1080) };
const DESK_SCALE = Number(process.env.DEMO_DESKTOP_SCALE ?? 4 / 3);
const desktop = {
  baseURL: BASE_URL,
  ...intl,
  ...(DESK_SCALE !== 1
    ? { viewport: null, launchOptions: { args: [`--force-device-scale-factor=${DESK_SCALE}`, `--window-size=${DESK.width},${DESK.height}`] } }
    : { viewport: DESK }),
  video: { mode: 'on' as const, size: { width: Math.round(DESK.width * DESK_SCALE), height: Math.round(DESK.height * DESK_SCALE) } },
};

export default defineConfig({
  testDir: './e2e/demo',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 120_000 * SLOWMO,
  // Every run empties it: two people recording in one checkout give each other their own DEMO_RAW_DIR.
  outputDir: process.env.DEMO_RAW_DIR ?? './demo-out/raw',
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/, use: shared },
    { name: 'demos', testMatch: '**/*.demo.ts', dependencies: ['setup'], use: { ...shared, storageState: STATE_PATH, video } },
    { name: 'public', testMatch: '**/*.public.ts', use: { ...shared, video } },
    { name: 'desktop', testMatch: '**/*.desktop.ts', dependencies: ['setup'], use: { ...desktop, storageState: STATE_PATH, actionTimeout: 15_000 * SLOWMO } },
  ],
  // Starts your dev server if it isn't running. Set DEMO_DEV_COMMAND, or DEMO_BASE_URL to a live URL.
  webServer: process.env.DEMO_DEV_COMMAND
    ? { command: process.env.DEMO_DEV_COMMAND, url: BASE_URL, reuseExistingServer: true, timeout: 120_000 }
    : undefined,
});
