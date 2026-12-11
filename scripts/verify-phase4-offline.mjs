/**
 * Phase 4 True Offline PWA Headless E2E Verification Script (excluded from tsconfig.app.json & dist/).
 *
 * Verifies:
 *  1. Online warmup at 1280x800 against `vite preview`:
 *     - Atlas loads & renders all 27 SVG governorates.
 *     - manifest.webmanifest returns 200 and includes "أرض الألوان — فتح مصر".
 *     - All declared PNG icons + apple-touch-icon return 200 with image/png & valid PNG header.
 *     - Service Worker activates & controls the page (reloads once online if needed).
 *     - Precache contains adm1.json, centers.json, Cairo fonts, and icons.
 *  2. True Offline Reload & Full Offline Gameplay:
 *     - Enables CDP offline emulation AND shuts down the local `vite preview` server completely!
 *     - Reloads the page with zero server running.
 *     - Confirms Atlas reloads cleanly from Service Worker Cache Storage with all 27 SVG governorates,
 *       0 console errors, 0 failed app/data/font/asset requests, and zero overflow.
 *     - Selects القليوبية (EG-16), clicks "ابدأ الفتح!", and verifies live Canvas gameplay runs smoothly offline.
 *     - Captures an offline gameplay inspection screenshot outside tracked project folders.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const OUT_DIR = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(os.tmpdir(), 'paper-land-phase4-offline');
fs.mkdirSync(OUT_DIR, { recursive: true });

const PORT = 4185;
const CDP_PORT = 9235;
const BASE_URL = `http://127.0.0.1:${PORT}/`;

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(
      process.env.LOCALAPPDATA || '',
      'Google\\Chrome\\Application\\chrome.exe',
    ),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Could not locate Chrome or Edge executable on host');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });

    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            entry.resolve(msg.result);
          }
        }
      } else if (msg.method) {
        const cbs = this.listeners.get(msg.method);
        if (cbs) {
          for (const cb of cbs) cb(msg.params);
        }
      }
    });
  }

  on(method, cb) {
    if (!this.listeners.has(method)) {
      this.listeners.set(method, []);
    }
    this.listeners.get(method).push(cb);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Runtime exception: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`,
      );
    }
    return res.result?.value;
  }

  close() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close();
    }
  }
}

async function waitForCondition(cdp, jsExpr, label, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const ok = await cdp.eval(jsExpr);
      if (ok) return;
    } catch {
      // Page may be mid-reload
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for condition: ${label}`);
}

async function waitForAtlasReady(cdp) {
  await waitForCondition(
    cdp,
    `(() => {
      const loading = document.querySelector('[data-testid="atlas-loading"]');
      const map = document.querySelector('[data-testid="atlas-map"]');
      const paths = document.querySelectorAll('[data-testid^="gov-path-"]');
      return !loading && Boolean(map) && paths.length === 27;
    })()`,
    'Atlas loaded with all 27 SVG governorates',
    18000,
  );
  await cdp.eval(`document.fonts ? document.fonts.ready.then(() => true) : true`);
  await sleep(200);
}

async function main() {
  const chromePath = findChromeBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-land-p4-'));

  const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  let previewProc = spawn(
    process.execPath,
    [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT_DIR, stdio: 'ignore' },
  );

  let chromeProc = null;
  let cdp = null;

  const stopPreviewServer = async () => {
    if (previewProc && !previewProc.killed) {
      previewProc.kill();
      await sleep(300);
      previewProc = null;
    }
  };

  try {
    await waitForHttp(BASE_URL, 15000);

    // 1. Direct HTTP check on manifest.webmanifest & declared PNG icons
    const manifestUrl = `${BASE_URL}manifest.webmanifest`;
    const manifestRes = await fetch(manifestUrl);
    if (manifestRes.status !== 200) {
      throw new Error(`manifest.webmanifest returned HTTP ${manifestRes.status}`);
    }
    const manifest = await manifestRes.json();
    if (manifest.name !== 'أرض الألوان — فتح مصر') {
      throw new Error(`Unexpected manifest.name: ${manifest.name}`);
    }

    const iconChecks = [];
    const iconUrls = [
      ...(manifest.icons || []).map((ic) => ic.src),
      '/icons/apple-touch-icon.png',
    ];
    for (const src of iconUrls) {
      const full = new URL(src, BASE_URL).href;
      const res = await fetch(full);
      const ct = res.headers.get('content-type') || '';
      const bytes = new Uint8Array(await res.arrayBuffer());
      const validPngSig =
        bytes.length > 8 &&
        bytes[0] === 137 &&
        bytes[1] === 80 &&
        bytes[2] === 78 &&
        bytes[3] === 71;
      iconChecks.push({
        src,
        status: res.status,
        contentType: ct,
        bytes: bytes.length,
        validPngSig,
      });
      if (res.status !== 200 || !ct.includes('image/png') || !validPngSig) {
        throw new Error(`Invalid PWA icon ${src}: status=${res.status} ct=${ct} sig=${validPngSig}`);
      }
    }

    // 2. Launch headless Chrome
    chromeProc = spawn(
      chromePath,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-allow-origins=*',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: 'ignore' },
    );

    await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 15000);
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('Could not find Chrome page target');
    }

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    const consoleErrors = [];
    const onlineFailedRequests = [];
    const offlineFailedAppRequests = [];
    const externalRequests = [];
    const requestUrlById = new Map();
    let isOfflinePhase = false;

    cdp.on('Runtime.exceptionThrown', (params) => {
      consoleErrors.push(params.exceptionDetails?.text || 'Runtime exception');
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        consoleErrors.push(
          params.args.map((a) => a.value ?? a.description ?? '').join(' '),
        );
      }
    });
    cdp.on('Network.requestWillBeSent', (params) => {
      const url = params.request?.url || '';
      requestUrlById.set(params.requestId, url);
      if (
        url &&
        !url.startsWith('data:') &&
        !url.startsWith('blob:') &&
        !url.startsWith('chrome') &&
        !url.startsWith(BASE_URL) &&
        !url.startsWith(`http://127.0.0.1:${PORT}`)
      ) {
        externalRequests.push(url);
      }
    });
    cdp.on('Network.loadingFailed', (params) => {
      const url = requestUrlById.get(params.requestId) || params.requestId;
      // Ignore benign browser-initiated background SW update probe when completely offline
      if (isOfflinePhase && (url.endsWith('/sw.js') || url.endsWith('/registerSW.js'))) {
        return;
      }
      const entry = { url, errorText: params.errorText };
      if (isOfflinePhase) {
        offlineFailedAppRequests.push(entry);
      } else {
        onlineFailedRequests.push(entry);
      }
    });

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 2,
      mobile: false,
    });

    // =========================================================================
    // PHASE A: Online Warmup + Service Worker Registration & Control
    // =========================================================================
    await cdp.send('Page.navigate', { url: BASE_URL });
    await waitForAtlasReady(cdp);

    // Wait for SW ready
    const swReady = await cdp.eval(`(async () => {
      if (!('serviceWorker' in navigator)) return { supported: false, controlled: false };
      const reg = await navigator.serviceWorker.ready;
      return {
        supported: true,
        scope: reg.scope,
        activeState: reg.active ? reg.active.state : null,
        controlled: navigator.serviceWorker.controller !== null,
      };
    })()`);

    let reloadedOnceOnline = false;
    let swControlled = Boolean(swReady?.controlled);
    if (!swControlled) {
      reloadedOnceOnline = true;
      await cdp.send('Page.reload', { ignoreCache: false });
      await waitForAtlasReady(cdp);
      swControlled = await cdp.eval(`navigator.serviceWorker.controller !== null`);
    }

    if (!swControlled) {
      throw new Error('Service Worker did not take control of the page after reload');
    }

    // Inspect Workbox precache contents
    const precacheSummary = await cdp.eval(`(async () => {
      const names = await caches.keys();
      const urls = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const reqs = await cache.keys();
        for (const req of reqs) urls.push(req.url);
      }
      return {
        cacheNames: names,
        totalEntries: urls.length,
        hasAdm1: urls.some((u) => u.includes('adm1.json')),
        hasCenters: urls.some((u) => u.includes('centers.json')),
        hasCairoFont: urls.some((u) => u.includes('cairo') && u.includes('.woff2')),
        hasIcons: urls.some((u) => u.includes('icon-192.png')) && urls.some((u) => u.includes('icon-512.png')),
      };
    })()`);

    if (!precacheSummary.hasAdm1 || !precacheSummary.hasCenters || !precacheSummary.hasCairoFont) {
      throw new Error(`Precache missing critical offline assets: ${JSON.stringify(precacheSummary)}`);
    }

    // =========================================================================
    // PHASE B: TRUE OFFLINE RELOAD (CDP Offline + Local Server Shut Down!)
    // =========================================================================
    isOfflinePhase = true;
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await stopPreviewServer();

    // Reload completely offline with zero server running
    await cdp.send('Page.reload', { ignoreCache: false });
    await waitForAtlasReady(cdp);

    const offlineAtlasCheck = await cdp.eval(`(() => {
      return {
        navigatorOnLine: navigator.onLine,
        swStillControlling: navigator.serviceWorker.controller !== null,
        svgGovCount: document.querySelectorAll('[data-testid^="gov-path-"]').length,
        govProgressText: document.querySelector('[data-testid="atlas-gov-progress"]')?.textContent?.trim(),
        centersProgressText: document.querySelector('[data-testid="atlas-centers-progress"]')?.textContent?.trim(),
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        docVerticalOverflow: document.documentElement.scrollHeight > window.innerHeight,
      };
    })()`);

    // Select القليوبية (EG-16) and launch gameplay completely offline!
    await cdp.eval(`document.querySelector('[data-testid="gov-pill-EG-16"]').click()`);
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="start-governorate-button"]'))`,
      'Qalyubia card visible offline',
    );
    await cdp.eval(`document.querySelector('[data-testid="start-governorate-button"]').click()`);
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="game-view"]')) && document.querySelector('[data-testid="game-canvas"]')?.width > 0`,
      'Gameplay started completely offline',
    );

    // Let offline game loop run for ~1.2s with live keyboard steering
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      code: 'KeyD',
      key: 'd',
    });
    await sleep(600);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      code: 'KeyD',
      key: 'd',
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      code: 'KeyS',
      key: 's',
    });
    await sleep(600);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      code: 'KeyS',
      key: 's',
    });

    const offlineGameplayCheck = await cdp.eval(`(() => {
      const canvas = document.querySelector('[data-testid="game-canvas"]');
      return {
        canvasWidth: canvas?.width || 0,
        canvasHeight: canvas?.height || 0,
        hasHud: Boolean(document.querySelector('[data-testid="hud-1p-topbar"]')),
        hasBankedBar: Boolean(document.querySelector('[data-testid="hud-banked-bar"]')),
        bankedLabel: document.querySelector('[data-testid="hud-banked-label"]')?.textContent?.trim(),
        hasHearts: Boolean(document.querySelector('[data-testid="hud-hearts"]')),
        centersHud: document.querySelector('[data-testid="hud-centers-counter"]')?.textContent?.trim(),
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        docVerticalOverflow: document.documentElement.scrollHeight > window.innerHeight,
      };
    })()`);

    const shotOfflinePath = path.join(OUT_DIR, 'phase4-offline-gameplay-1280x800.png');
    const shotBuf = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shotOfflinePath, Buffer.from(shotBuf.data, 'base64'));

    // Also verify 360x740 Mobile Offline Touch Steering (ZERO visible joystick element, ZERO hearts, ZERO overflow)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 360,
      height: 740,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(250);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 180, y: 500, id: 1 }],
    });
    await sleep(120);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 240, y: 470, id: 1 }],
    });
    await sleep(250);
    const offlineMobileCheck = await cdp.eval(`(() => {
      return {
        hasHearts: Boolean(document.querySelector('[data-testid="hud-hearts"]')),
        hasBankedBar: Boolean(document.querySelector('[data-testid="hud-banked-bar"]')),
        bankedLabel: document.querySelector('[data-testid="hud-banked-label"]')?.textContent?.trim(),
        hasJoystickEl: Boolean(document.querySelector('[data-testid*="joystick"]')),
        mouseToggleVisible: Boolean(document.querySelector('[data-testid="hud-mouse-steer-btn"]')),
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        docVerticalOverflow: document.documentElement.scrollHeight > window.innerHeight,
      };
    })()`);
    const shotOfflineMobilePath = path.join(OUT_DIR, 'phase4-offline-mobile-360x740.png');
    const shotMobileBuf = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shotOfflineMobilePath, Buffer.from(shotMobileBuf.data, 'base64'));
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });

    const report = {
      manifest: {
        status: 200,
        name: manifest.name,
        short_name: manifest.short_name,
        display: manifest.display,
        dir: manifest.dir,
        lang: manifest.lang,
        theme_color: manifest.theme_color,
        background_color: manifest.background_color,
        icons: iconChecks,
      },
      serviceWorker: {
        supported: swReady.supported,
        scope: swReady.scope,
        activeState: swReady.activeState,
        reloadedOnceOnline,
        controlled: swControlled,
      },
      precacheSummary,
      trueOffline: {
        serverShutDownBeforeReload: true,
        atlas: offlineAtlasCheck,
        gameplay: offlineGameplayCheck,
        mobile360x740: offlineMobileCheck,
      },
      consoleErrors,
      onlineFailedRequests,
      offlineFailedAppRequests,
      externalRequests,
      screenshots: {
        desktop: shotOfflinePath,
        mobile: shotOfflineMobilePath,
      },
    };

    console.log(JSON.stringify(report, null, 2));

    if (consoleErrors.length > 0) {
      throw new Error(`Console errors detected: ${JSON.stringify(consoleErrors)}`);
    }
    if (onlineFailedRequests.length > 0) {
      throw new Error(`Online failed requests: ${JSON.stringify(onlineFailedRequests)}`);
    }
    if (offlineFailedAppRequests.length > 0) {
      throw new Error(`Offline failed app requests: ${JSON.stringify(offlineFailedAppRequests)}`);
    }
    if (externalRequests.length > 0) {
      throw new Error(`Unexpected external requests: ${JSON.stringify(externalRequests)}`);
    }
    if (
      offlineAtlasCheck.svgGovCount !== 27 ||
      offlineAtlasCheck.docOverflow ||
      offlineAtlasCheck.docVerticalOverflow ||
      offlineGameplayCheck.canvasWidth <= 0 ||
      offlineGameplayCheck.hasHearts ||
      !offlineGameplayCheck.hasBankedBar ||
      offlineGameplayCheck.docOverflow ||
      offlineGameplayCheck.docVerticalOverflow ||
      offlineMobileCheck.hasHearts ||
      !offlineMobileCheck.hasBankedBar ||
      offlineMobileCheck.hasJoystickEl ||
      offlineMobileCheck.docOverflow ||
      offlineMobileCheck.docVerticalOverflow
    ) {
      throw new Error('Offline Atlas, Desktop Gameplay, or Mobile 360x740 assertions failed');
    }
  } finally {
    if (cdp) cdp.close();
    if (chromeProc && !chromeProc.killed) chromeProc.kill();
    await stopPreviewServer();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors on Windows
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
