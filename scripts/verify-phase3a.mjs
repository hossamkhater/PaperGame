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
  path.join(os.tmpdir(), 'paper-land-egypt-phase3a-screenshots');
const PREVIEW_PORT = 4181;
const CDP_PORT = 9231;
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}/`;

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

async function waitForSelector(cdp, selector, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = await cdp.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    if (found) return;
    await sleep(100);
  }
  const diag = await cdp
    .eval(`({ url: location.href, htmlLen: document.body?.innerHTML?.length, text: document.body?.innerText?.slice(0, 300) })`)
    .catch(() => null);
  throw new Error(`Timed out waiting for selector: ${selector} | diag=${JSON.stringify(diag)}`);
}

async function dispatchKey(cdp, type, code, key, keyCode) {
  await cdp.send('Input.dispatchKeyEvent', {
    type,
    code,
    key,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
}

async function sweepCurvedMouseLoop(cdp, centerX, centerY, radius) {
  // Smooth 360° curved mouse-follow loop: starts from initial SW heading, sweeps S -> SE -> E -> N -> NW
  // cleanly back into the starting base (closing an organic curved capture without crossing own trail).
  const waypoints = [
    { angle: 2.35, ms: 260 }, // SW outward from base
    { angle: 1.55, ms: 280 }, // curve S
    { angle: 0.75, ms: 300 }, // curve SE
    { angle: -0.05, ms: 340 }, // curve E
    { angle: -0.85, ms: 380 }, // curve NE
    { angle: -1.65, ms: 420 }, // curve N
    { angle: -2.45, ms: 520 }, // curve NW straight back into starting base!
  ];

  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: Math.round(centerX + Math.cos(waypoints[0].angle) * radius),
    y: Math.round(centerY + Math.sin(waypoints[0].angle) * radius),
    pointerType: 'mouse',
  });
  await sleep(50);

  for (const wp of waypoints) {
    const x = Math.round(centerX + Math.cos(wp.angle) * radius);
    const y = Math.round(centerY + Math.sin(wp.angle) * radius);
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      pointerType: 'mouse',
    });
    await sleep(wp.ms);
  }
}

async function sweepTouchJoystickLoop(cdp, originX, originY, radius = 44) {
  // Real touch-pointer virtual joystick sweep closing an organic curved loop in mobile mode
  const waypoints = [
    { angle: 2.35, ms: 260 },
    { angle: 1.55, ms: 280 },
    { angle: 0.75, ms: 300 },
    { angle: -0.05, ms: 340 },
    { angle: -0.85, ms: 380 },
    { angle: -1.65, ms: 420 },
    { angle: -2.45, ms: 520 },
  ];

  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: originX, y: originY, id: 1 }],
  });
  await sleep(40);

  for (const wp of waypoints) {
    const x = Math.round(originX + Math.cos(wp.angle) * radius);
    const y = Math.round(originY + Math.sin(wp.angle) * radius);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y, id: 1 }],
    });
    await sleep(wp.ms);
  }

  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const chromePath = findChromeBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-land-chrome-'));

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
      if (p.response?.status >= 400) {
        failedRequests.push(`HTTP ${p.response.status}: ${p.response.url}`);
      }
    });

    // =========================================================================
    // SCENARIO A: 1280x800 Desktop — 2P Split-Screen on Full Egypt (EG-ALL)
    // =========================================================================
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url: BASE_URL });
    await waitForSelector(cdp, '[data-testid="launch-egypt-2p"]');
    await cdp.eval(`document.fonts.ready`);
    await cdp.eval(`document.querySelector('[data-testid="launch-egypt-2p"]').click()`);
    await waitForSelector(cdp, '[data-testid="hud-p1"]');
    await waitForSelector(cdp, '[data-testid="hud-p2"]');
    await waitForSelector(cdp, '[data-testid="game-canvas"]');
    await sleep(300);

    const sampleHalves = () =>
      cdp.eval(`(() => {
        const c = document.querySelector('[data-testid="game-canvas"]');
        const tmp = document.createElement('canvas');
        tmp.width = 160; tmp.height = 100;
        const ctx = tmp.getContext('2d');
        ctx.drawImage(c, 0, 0, 160, 100);
        const d = ctx.getImageData(0, 0, 160, 100).data;
        let leftHash = 2166136261, rightHash = 2166136261;
        for (let y = 15; y < 85; y++) {
          for (let x = 10; x < 70; x++) {
            const idx = (y * 160 + x) * 4;
            leftHash = Math.imul(leftHash ^ d[idx] ^ (d[idx+1]<<8) ^ (d[idx+2]<<16), 16777619) >>> 0;
          }
          for (let x = 90; x < 150; x++) {
            const idx = (y * 160 + x) * 4;
            rightHash = Math.imul(rightHash ^ d[idx] ^ (d[idx+1]<<8) ^ (d[idx+2]<<16), 16777619) >>> 0;
          }
        }
        return { leftHash, rightHash };
      })()`);

    const before2P = await sampleHalves();

    // Multi-direction curved steering for P1 (WASD, inland SE->S->SW) & P2 (Arrows, inland W->NW->N)
    await dispatchKey(cdp, 'keyDown', 'KeyD', 'd', 68);
    await dispatchKey(cdp, 'keyDown', 'ArrowLeft', 'ArrowLeft', 37);
    await sleep(260);
    await dispatchKey(cdp, 'keyDown', 'KeyS', 's', 83);
    await dispatchKey(cdp, 'keyDown', 'ArrowUp', 'ArrowUp', 38);
    await sleep(260);
    await dispatchKey(cdp, 'keyUp', 'KeyD', 'd', 68);
    await dispatchKey(cdp, 'keyUp', 'ArrowLeft', 'ArrowLeft', 37);
    await sleep(240);
    await dispatchKey(cdp, 'keyDown', 'KeyA', 'a', 65);
    await dispatchKey(cdp, 'keyDown', 'ArrowLeft', 'ArrowLeft', 37);
    await sleep(220);
    await dispatchKey(cdp, 'keyUp', 'KeyS', 's', 83);
    await dispatchKey(cdp, 'keyUp', 'KeyA', 'a', 65);
    await dispatchKey(cdp, 'keyUp', 'ArrowUp', 'ArrowUp', 38);
    await dispatchKey(cdp, 'keyUp', 'ArrowLeft', 'ArrowLeft', 37);
    await sleep(120);

    const after2P = await sampleHalves();

    const desktopMetrics = await cdp.eval(`(() => {
      const p1 = document.querySelector('[data-testid="hud-p1"]').getBoundingClientRect();
      const p2 = document.querySelector('[data-testid="hud-p2"]').getBoundingClientRect();
      const canvas = document.querySelector('[data-testid="game-canvas"]');
      return {
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        docVerticalOverflow: document.documentElement.scrollHeight > window.innerHeight,
        p1Rect: { left: Math.round(p1.left), right: Math.round(p1.right), top: Math.round(p1.top) },
        p2Rect: { left: Math.round(p2.left), right: Math.round(p2.right), top: Math.round(p2.top) },
        p1Text: document.querySelector('[data-testid="hud-p1"]').innerText.replace(/\\s+/g, ' ').trim(),
        p2Text: document.querySelector('[data-testid="hud-p2"]').innerText.replace(/\\s+/g, ' ').trim(),
        canvasW: canvas.width,
        canvasH: canvas.height,
      };
    })()`);

    const shot2PPath = path.join(OUT_DIR, 'phase3a-egypt-2p-1280x800.png');
    const shot2P = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shot2PPath, Buffer.from(shot2P.data, 'base64'));

    // =========================================================================
    // SCENARIO B1: 1280x800 Desktop 1P Mouse-Follow 360° Curved Loop + Keyboard Takeover
    // =========================================================================
    await cdp.send('Page.navigate', { url: BASE_URL });
    await waitForSelector(cdp, '[data-testid="launch-qalyubia-1p-easy"]');
    await cdp.eval(`document.querySelector('[data-testid="launch-qalyubia-1p-easy"]').click()`);
    await waitForSelector(cdp, '[data-testid="hud-mouse-steer-btn"]');
    await sleep(250);

    const initialPctDesktop1P = await cdp.eval(
      `document.querySelector('[data-testid="hud-1p-topbar"]')?.innerText || ''`,
    );
    await sweepCurvedMouseLoop(cdp, 640, 400, 170);
    await sleep(220);
    const afterPctDesktop1P = await cdp.eval(
      `document.querySelector('[data-testid="hud-1p-topbar"]')?.innerText || ''`,
    );

    // Keyboard takeover check: leave mouse idle on left, press KeyD and confirm active movement
    const beforeKbHash = await sampleHalves();
    await dispatchKey(cdp, 'keyDown', 'KeyD', 'd', 68);
    await sleep(280);
    await dispatchKey(cdp, 'keyUp', 'KeyD', 'd', 68);
    await sleep(120);
    const afterKbHash = await sampleHalves();
    const keyboardTakeoverMoved =
      beforeKbHash.leftHash !== afterKbHash.leftHash ||
      beforeKbHash.rightHash !== afterKbHash.rightHash;

    // =========================================================================
    // SCENARIO B2: 360x740 Mobile — 1P Easy Gameplay on Qalyubia (EG-16) via Touch Joystick
    // =========================================================================
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 360,
      height: 740,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.send('Page.navigate', { url: BASE_URL });
    await waitForSelector(cdp, '[data-testid="launch-qalyubia-1p-easy"]');
    await cdp.eval(`document.fonts.ready`);
    await cdp.eval(`document.querySelector('[data-testid="launch-qalyubia-1p-easy"]').click()`);
    await waitForSelector(cdp, '[data-testid="hud-banked-bar"]');
    await waitForSelector(cdp, '[data-testid="hud-centers-counter"]');
    await sleep(250);

    // 1. Perform a real touch virtual-joystick 360° curved sweep to close an organic loop
    await sweepTouchJoystickLoop(cdp, 180, 520, 46);
    await sleep(180);

    // 2. Carve a short smooth curved touch arc outward so both captured organic curve AND curved trail show cleanly
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 180, y: 520, id: 2 }],
    });
    for (let i = 0; i <= 7; i++) {
      const a = -0.35 + (i / 7) * 1.1;
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          {
            x: Math.round(180 + Math.cos(a) * 44),
            y: Math.round(520 + Math.sin(a) * 44),
            id: 2,
          },
        ],
      });
      await sleep(60);
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await sleep(80);

    const mobileMetrics = await cdp.eval(`(() => {
      const hasHearts = Boolean(document.querySelector('[data-testid="hud-hearts"]'));
      const bankedLabel = document.querySelector('[data-testid="hud-banked-label"]')?.innerText?.trim() || '';
      const hasBankedBar = Boolean(document.querySelector('[data-testid="hud-banked-bar"]'));
      const hasJoystickEl = Boolean(document.querySelector('[data-testid*="joystick"]'));
      const centers = document.querySelector('[data-testid="hud-centers-counter"]')?.innerText?.trim() || '';
      const topbar = document.querySelector('[data-testid="hud-1p-topbar"]')?.innerText?.replace(/\\s+/g, ' ').trim() || '';
      const mouseToggleVisible = Boolean(document.querySelector('[data-testid="hud-mouse-steer-btn"]'));
      const canvas = document.querySelector('[data-testid="game-canvas"]');
      return {
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        docVerticalOverflow: document.documentElement.scrollHeight > window.innerHeight,
        hasHearts,
        bankedLabel,
        hasBankedBar,
        hasJoystickEl,
        centers,
        topbar,
        mouseToggleVisible,
        canvasW: canvas.width,
        canvasH: canvas.height,
      };
    })()`);

    const shot1PPath = path.join(OUT_DIR, 'phase3a-qalyubia-1p-360x740.png');
    const shot1P = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shot1PPath, Buffer.from(shot1P.data, 'base64'));

    const extractPct = (txt) => {
      const m = String(txt).match(/(\d+\.\d+)%/);
      return m ? Number(m[1]) : 0;
    };

    const report = {
      consoleErrors,
      failedRequests,
      externalRequests,
      desktop1280x800: {
        ...desktopMetrics,
        leftMoved: before2P.leftHash !== after2P.leftHash,
        rightMoved: before2P.rightHash !== after2P.rightHash,
        p1StrictlyLeftHalf: desktopMetrics.p1Rect.left >= 0 && desktopMetrics.p1Rect.right < 640,
        p2StrictlyRightHalf: desktopMetrics.p2Rect.left > 640 && desktopMetrics.p2Rect.right <= 1280,
      },
      desktop1PMouseLoopCapture: {
        beforePct: extractPct(initialPctDesktop1P),
        afterPct: extractPct(afterPctDesktop1P),
        capturedViaCurvedMouseSweep:
          extractPct(afterPctDesktop1P) > extractPct(initialPctDesktop1P),
        keyboardTakeoverMoved,
      },
      mobile360x740: {
        ...mobileMetrics,
        percent: extractPct(mobileMetrics.topbar),
      },
      screenshots: {
        egypt2PDesktop: shot2PPath,
        qalyubia1PMobile: shot1PPath,
      },
    };

    console.log(JSON.stringify(report, null, 2));

    const failures = [];
    if (consoleErrors.length > 0) failures.push(`Console errors: ${consoleErrors.join('; ')}`);
    if (failedRequests.length > 0) failures.push(`Failed requests: ${failedRequests.join('; ')}`);
    if (externalRequests.length > 0) failures.push(`External requests: ${externalRequests.join('; ')}`);
    if (desktopMetrics.docOverflow) failures.push('1280x800 horizontal overflow detected');
    if (desktopMetrics.docVerticalOverflow) failures.push('1280x800 vertical overflow detected');
    if (!report.desktop1280x800.p1StrictlyLeftHalf) failures.push('P1 HUD not strictly in physical LEFT half');
    if (!report.desktop1280x800.p2StrictlyRightHalf) failures.push('P2 HUD not strictly in physical RIGHT half');
    if (!desktopMetrics.p1Text.includes('العواصم:')) failures.push('Full Egypt 2P P1 HUD missing العواصم term');
    if (!desktopMetrics.p2Text.includes('العواصم:')) failures.push('Full Egypt 2P P2 HUD missing العواصم term');
    if (!report.desktop1280x800.leftMoved) failures.push('P1 LEFT viewport did not move');
    if (!report.desktop1280x800.rightMoved) failures.push('P2 RIGHT viewport did not move');
    if (!report.desktop1PMouseLoopCapture.capturedViaCurvedMouseSweep) {
      failures.push('1P curved 360° mouse sweep did not capture new territory');
    }
    if (!keyboardTakeoverMoved) {
      failures.push('1P keyboard takeover after mouse steering failed');
    }
    if (mobileMetrics.mouseToggleVisible) {
      failures.push('Mouse steering toggle should be hidden on mobile 360x740');
    }
    if (mobileMetrics.docOverflow) failures.push('360x740 horizontal overflow detected');
    if (mobileMetrics.docVerticalOverflow) failures.push('360x740 vertical overflow detected');
    if (mobileMetrics.hasHearts) failures.push('360x740 hearts UI should be removed');
    if (!mobileMetrics.hasBankedBar || !mobileMetrics.bankedLabel.includes('رصيد الفتح:')) {
      failures.push('360x740 banked conquest credit bar missing');
    }
    if (mobileMetrics.hasJoystickEl) failures.push('360x740 visible joystick element should not exist');
    if (!mobileMetrics.centers.includes('/11')) failures.push('360x740 Qalyubia centers counter missing /11');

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
  console.error('[VERIFY FATAL]', err);
  process.exit(1);
});
