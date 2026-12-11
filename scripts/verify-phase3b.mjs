import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const OUT_DIR =
  process.argv[2] ||
  path.join(os.tmpdir(), 'paper-land-egypt-phase3b-screenshots');
const PREVIEW_PORT = 4183;
const CDP_PORT = 9233;
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}/`;

const CENTERS_JSON_PATH = path.join(
  ROOT_DIR,
  'public',
  'content',
  'packs',
  'egypt',
  'centers.json',
);

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Could not locate Chrome or Edge binary');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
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
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        const list = this.listeners.get(msg.method);
        if (list) {
          for (const fn of list) fn(msg.params);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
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
        `Page eval error: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`,
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function waitForCondition(cdp, jsExpr, label, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await cdp.eval(`Boolean(${jsExpr})`);
    if (ok) return;
    await sleep(100);
  }
  const diag = await cdp
    .eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 300) })`)
    .catch(() => null);
  throw new Error(`Timed out waiting for ${label} | diag=${JSON.stringify(diag)}`);
}

async function waitForAtlasReady(cdp) {
  await waitForCondition(
    cdp,
    `!document.querySelector('[data-testid="atlas-loading"]') && document.querySelectorAll('[data-testid^="gov-path-"]').length === 27`,
    'Atlas ready (27 SVG governorates rendered & loading gone)',
  );
  await cdp.eval(`document.fonts.ready`);
  await sleep(150);
}

async function pressEscape(cdp) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    code: 'Escape',
    key: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    code: 'Escape',
    key: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await sleep(120);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const centersJson = JSON.parse(fs.readFileSync(CENTERS_JSON_PATH, 'utf8'));
  const expectedQalyubiaCenters = centersJson.governorates
    .find((g) => g.id === 'EG-16')
    .centers.map((c) => c.nameAr);

  const chromePath = findChromeBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-land-3b-chrome-'));
  const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');

  const previewProc = spawn(
    process.execPath,
    [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
    { cwd: ROOT_DIR, stdio: 'pipe' },
  );

  let chromeProc = null;
  let cdp = null;

  try {
    await waitForHttp(BASE_URL, 15000);

    chromeProc = spawn(
      chromePath,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--remote-allow-origins=*',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: 'pipe' },
    );

    await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 15000);
    const targetsRes = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('No Chrome page target found');
    }

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    const consoleErrors = [];
    const failedRequests = [];
    const externalRequests = [];
    const loadedPackUrls = new Set();

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        consoleErrors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      consoleErrors.push(p.exceptionDetails?.text || 'Uncaught exception');
    });
    cdp.on('Network.requestWillBeSent', (p) => {
      const url = p.request?.url || '';
      if (
        url &&
        !url.startsWith(BASE_URL) &&
        !url.startsWith('data:') &&
        !url.startsWith('blob:') &&
        url !== 'about:blank'
      ) {
        externalRequests.push(url);
      }
    });
    cdp.on('Network.loadingFailed', (p) => {
      failedRequests.push(`${p.type}: ${p.errorText}`);
    });
    cdp.on('Network.responseReceived', (p) => {
      const url = p.response?.url || '';
      if (url.includes('adm1.json') || url.includes('centers.json')) {
        loadedPackUrls.add(url);
      }
      if (p.response?.status >= 400) {
        failedRequests.push(`HTTP ${p.response.status}: ${url}`);
      }
    });

    // =========================================================================
    // SCENARIO 1: Desktop 1280x800 — Atlas + Qalyubia Card + Modals + Start Match
    // =========================================================================
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url: BASE_URL });
    await waitForAtlasReady(cdp);

    // Ensure القليوبية (EG-16) is selected via quick-picker / SVG
    await cdp.eval(`document.querySelector('[data-testid="gov-pill-EG-16"]').click()`);
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="governorate-card"]'))`,
      'GovernorateCard visible for EG-16',
    );
    await sleep(150);

    const desktopAtlasCheck = await cdp.eval(`(() => {
      const cardText = document.querySelector('[data-testid="governorate-card"]')?.innerText || '';
      const centersText = document.querySelector('[data-testid="governorate-centers-list"]')?.innerText || '';
      return {
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        docVerticalOverflow: document.documentElement.scrollHeight > window.innerHeight,
        svgGovCount: document.querySelectorAll('[data-testid^="gov-path-"]').length,
        hasMuteBtn: Boolean(document.querySelector('[data-testid="mute-button"]')),
        govProgressText: document.querySelector('[data-testid="atlas-gov-progress"]')?.innerText?.trim(),
        centersProgressText: document.querySelector('[data-testid="atlas-centers-progress"]')?.innerText?.trim(),
        cardText,
        centersText,
      };
    })()`);

    const missingQalyubiaCenters = expectedQalyubiaCenters.filter(
      (name) => !desktopAtlasCheck.centersText.includes(name),
    );

    const shotAtlasDesktop = path.join(OUT_DIR, 'phase3b-atlas-qalyubia-1280x800.png');
    const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shotAtlasDesktop, Buffer.from(shot1.data, 'base64'));

    // Check CountryHubModal + Escape dismissal
    await cdp.eval(`document.querySelector('[data-testid="country-selector-button"]').click()`);
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="country-hub-modal"]'))`,
      'CountryHubModal open',
    );
    const countryModalText = await cdp.eval(
      `document.querySelector('[data-testid="country-hub-modal"]')?.innerText || ''`,
    );
    await pressEscape(cdp);
    const countryModalClosedByEsc = await cdp.eval(
      `!document.querySelector('[data-testid="country-hub-modal"]')`,
    );

    // Open SetupModal -> verify 10 vivid palette swatches & 2P distinct color collision prevention
    await cdp.eval(`document.querySelector('[data-testid="open-setup-button"]').click()`);
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="setup-modal"]'))`,
      'SetupModal open',
    );
    await cdp.eval(`document.querySelector('[data-testid="mode-2p-button"]').click()`);
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="p2-setup-section"]'))`,
      '2P section visible in SetupModal',
    );

    // Attempt to set P2 color equal to P1's currently selected color -> verify auto-resolution prevents collision
    const setupCheck = await cdp.eval(`(() => {
      const p1Swatches = Array.from(document.querySelectorAll('button[data-testid^="p1-color-"]'));
      const p2Swatches = Array.from(document.querySelectorAll('button[data-testid^="p2-color-"]'));
      const p1ActiveBefore = p1Swatches.find((el) => el.getAttribute('aria-pressed') === 'true')?.getAttribute('data-color-id');
      const collidingP2Btn = document.querySelector('button[data-testid="p2-color-' + p1ActiveBefore + '"]');
      if (collidingP2Btn) collidingP2Btn.click();
      return {
        p1SwatchCount: p1Swatches.length,
        p2SwatchCount: p2Swatches.length,
        p1ActiveBefore,
      };
    })()`);
    await sleep(120);

    const setupAfterCollision = await cdp.eval(`(() => {
      const p1Shapes = Array.from(document.querySelectorAll('button[data-testid^="p1-shape-"]'));
      const p2Shapes = Array.from(document.querySelectorAll('button[data-testid^="p2-shape-"]'));
      const p1StarBtn = document.querySelector('button[data-testid="p1-shape-star_badge"]');
      const p2HexBtn = document.querySelector('button[data-testid="p2-shape-hexagon"]');
      if (p1StarBtn) p1StarBtn.click();
      if (p2HexBtn) p2HexBtn.click();
      const p1Active = Array.from(document.querySelectorAll('button[data-testid^="p1-color-"]'))
        .find((el) => el.getAttribute('aria-pressed') === 'true')?.getAttribute('data-color-id');
      const p2Active = Array.from(document.querySelectorAll('button[data-testid^="p2-color-"]'))
        .find((el) => el.getAttribute('aria-pressed') === 'true')?.getAttribute('data-color-id');
      return {
        p1Active,
        p2Active,
        p1ShapeCount: p1Shapes.length,
        p2ShapeCount: p2Shapes.length,
        distinctColorsEnforced: Boolean(p1Active && p2Active && p1Active !== p2Active),
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        docVerticalOverflow: document.documentElement.scrollHeight > window.innerHeight,
      };
    })()`);
    await sleep(100);

    const shotSetup2P = path.join(OUT_DIR, 'phase3b-setup-2p-1280x800.png');
    const shot2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shotSetup2P, Buffer.from(shot2.data, 'base64'));

    // Dismiss SetupModal with Escape, switch back to 1P? Actually 2P works great on 1280x800 too — let's click ابدأ الفتح!
    await pressEscape(cdp);
    const setupModalClosedByEsc = await cdp.eval(
      `!document.querySelector('[data-testid="setup-modal"]')`,
    );

    await cdp.eval(`document.querySelector('[data-testid="start-governorate-button"]').click()`);
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="game-view"]')) && Boolean(document.querySelector('[data-testid="game-canvas"]'))`,
      'Gameplay started after clicking ابدأ الفتح!',
    );
    await sleep(1200);
    const gameplayStarted = await cdp.eval(
      `Boolean(document.querySelector('[data-testid="game-view"]')) && document.querySelector('[data-testid="game-canvas"]').width > 0`,
    );
    const shotGameplay = path.join(OUT_DIR, 'refinement-gameplay-2p-1280x800.png');
    const shotGameBuf = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shotGameplay, Buffer.from(shotGameBuf.data, 'base64'));

    // =========================================================================
    // SCENARIO 2: Mobile 360x740 — Atlas + Quick-Picker + Qalyubia Bottom Sheet + 2P Gate
    // =========================================================================
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 360,
      height: 740,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.send('Page.navigate', { url: BASE_URL });
    await waitForAtlasReady(cdp);

    // Tap القليوبية pill in quick-picker to open mobile bottom sheet
    await cdp.eval(`document.querySelector('[data-testid="gov-pill-EG-16"]').click()`);
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="governorate-card"]'))`,
      'Mobile GovernorateCard bottom sheet open',
    );
    await sleep(180);

    const mobileAtlasCheck = await cdp.eval(`(() => {
      const cardRect = document.querySelector('[data-testid="governorate-card"]').getBoundingClientRect();
      return {
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        docVerticalOverflow: document.documentElement.scrollHeight > window.innerHeight,
        svgGovCount: document.querySelectorAll('[data-testid^="gov-path-"]').length,
        cardHeightPx: Math.round(cardRect.height),
        cardWithin60Dvh: cardRect.height <= window.innerHeight * 0.62,
      };
    })()`);

    const shotAtlasMobile = path.join(OUT_DIR, 'phase3b-atlas-mobile-360x740.png');
    const shot3 = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shotAtlasMobile, Buffer.from(shot3.data, 'base64'));

    // Also verify 2P gating on mobile 360x740
    await pressEscape(cdp);
    await cdp.eval(`document.querySelector('[data-testid="open-setup-button"]').click()`);
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[data-testid="setup-modal"]'))`,
      'Mobile SetupModal open',
    );
    const mobile2PGate = await cdp.eval(`(() => {
      const btn2p = document.querySelector('[data-testid="mode-2p-button"]');
      const note = document.querySelector('[data-testid="two-player-unsupported-note"]')?.innerText?.trim() || '';
      const easyLabel = document.querySelector('[data-testid="difficulty-easy"]')?.innerText?.trim() || '';
      return {
        mode2PDisabled: Boolean(btn2p?.disabled),
        unsupportedNote: note,
        easyLabel,
      };
    })()`);

    const report = {
      consoleErrors,
      failedRequests,
      externalRequests,
      loadedPackFilesCount: loadedPackUrls.size,
      desktop1280x800: {
        docOverflow: desktopAtlasCheck.docOverflow,
        docVerticalOverflow: desktopAtlasCheck.docVerticalOverflow,
        svgGovCount: desktopAtlasCheck.svgGovCount,
        hasMuteBtn: desktopAtlasCheck.hasMuteBtn,
        govProgressText: desktopAtlasCheck.govProgressText,
        centersProgressText: desktopAtlasCheck.centersProgressText,
        expectedQalyubiaCentersCount: expectedQalyubiaCenters.length,
        missingQalyubiaCenters,
        countryModalHasSaudiArabWorldWorld:
          countryModalText.includes('السعودية') &&
          countryModalText.includes('الوطن العربي') &&
          countryModalText.includes('خريطة العالم'),
        countryModalClosedByEsc,
        setupModal: {
          ...setupCheck,
          ...setupAfterCollision,
          setupModalClosedByEsc,
        },
        gameplayStarted,
      },
      mobile360x740: {
        ...mobileAtlasCheck,
        ...mobile2PGate,
      },
      screenshots: {
        atlasQalyubiaDesktop: shotAtlasDesktop,
        setup2PDesktop: shotSetup2P,
        atlasMobile: shotAtlasMobile,
      },
    };

    console.log(JSON.stringify(report, null, 2));

    const failures = [];
    if (consoleErrors.length > 0) failures.push(`Console errors: ${consoleErrors.join('; ')}`);
    if (failedRequests.length > 0) failures.push(`Failed requests: ${failedRequests.join('; ')}`);
    if (externalRequests.length > 0) failures.push(`External requests: ${externalRequests.join('; ')}`);
    if (desktopAtlasCheck.docOverflow) failures.push('1280x800 horizontal overflow');
    if (desktopAtlasCheck.docVerticalOverflow) failures.push('1280x800 vertical overflow');
    if (desktopAtlasCheck.svgGovCount !== 27) failures.push(`Expected 27 SVG governorates, got ${desktopAtlasCheck.svgGovCount}`);
    if (missingQalyubiaCenters.length > 0) failures.push(`Missing EG-16 centers: ${missingQalyubiaCenters.join(', ')}`);
    if (!countryModalClosedByEsc) failures.push('CountryHubModal did not close on Escape');
    if (setupCheck.p1SwatchCount !== 10 || setupCheck.p2SwatchCount !== 10) failures.push('SetupModal did not render all 10 palette swatches');
    if (!setupAfterCollision.distinctColorsEnforced) failures.push('2P distinct color collision prevention failed');
    if (!setupModalClosedByEsc) failures.push('SetupModal did not close on Escape');
    if (!gameplayStarted) failures.push('Clicking ابدأ الفتح! did not start gameplay');
    if (mobileAtlasCheck.docOverflow) failures.push('360x740 horizontal overflow');
    if (mobileAtlasCheck.docVerticalOverflow) failures.push('360x740 vertical overflow');
    if (!mobile2PGate.mode2PDisabled) failures.push('2P mode was not disabled on 360x740 mobile');
    if (!mobile2PGate.unsupportedNote.includes('متاح على الكمبيوتر')) failures.push('Missing mobile 2P notice text');
    if (mobile2PGate.easyLabel !== 'سهل') failures.push(`Expected easy label 'سهل', got '${mobile2PGate.easyLabel}'`);

    if (failures.length > 0) {
      console.error('VERIFICATION FAILED:\n - ' + failures.join('\n - '));
      process.exitCode = 1;
    }
  } finally {
    cdp?.close();
    if (chromeProc && !chromeProc.killed) {
      chromeProc.kill();
    }
    if (previewProc && !previewProc.killed) {
      previewProc.kill();
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error('[VERIFY 3B FATAL]', err);
  process.exit(1);
});
