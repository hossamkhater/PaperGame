/**
 * Generates crisp, anti-aliased real PNG PWA icons for «أرض الألوان — فتح مصر»
 * using pure Node.js (`node:zlib`, zero external dependencies).
 *
 * Outputs:
 *  - public/icons/icon-192.png          (192x192, any)
 *  - public/icons/icon-512.png          (512x512, any)
 *  - public/icons/icon-maskable-512.png (512x512, maskable with safe-zone padding)
 *  - public/icons/apple-touch-icon.png  (180x180, iOS home screen)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUT_DIR = path.resolve(__dirname, '../public/icons');

// CRC32 table for valid PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sdRoundedRect(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - halfW + r;
  const qy = Math.abs(py - cy) - halfH + r;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function pointInPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2)) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function distToPolyOutline(px, py, poly) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const d = distToSegment(px, py, a[0], a[1], b[0], b[1]);
    if (d < best) best = d;
  }
  return best;
}

// Vivid Paper.io Egypt palette
const C_SEA = [203, 233, 255];
const C_BLUE = [0, 123, 255];
const C_BLUE_DARK = [0, 85, 184];
const C_WHITE = [255, 255, 255];
const C_GREEN = [0, 214, 75];
const C_GREEN_DARK = [0, 158, 54];
const C_ORANGE = [255, 122, 0];
const C_RED = [255, 42, 60];
const C_RED_DARK = [196, 16, 34];
const C_YELLOW = [255, 214, 0];
const C_CROWN_STROKE = [154, 103, 0];
const C_NAVY = [30, 58, 95];
const C_PUPIL = [15, 23, 42];

const CROWN_POLY = [
  [-0.175, -0.235],
  [-0.175, -0.355],
  [-0.065, -0.29],
  [0.0, -0.395],
  [0.065, -0.29],
  [0.175, -0.355],
  [0.175, -0.235],
];

/**
 * Evaluates icon color at normalized coords u, v in [-0.5, 0.5].
 * For maskable icons, scales focal art cleanly inside the central safe zone.
 */
function sampleIconColor(u, v, maskable) {
  // Base background: cheerful bright royal blue for maskable bleed, or sky-sea framed card for standard
  let r = C_SEA[0];
  let g = C_SEA[1];
  let b = C_SEA[2];

  // Outer vivid blue badge
  const outerDist = maskable
    ? -1
    : sdRoundedRect(u, v, 0, 0, 0.465, 0.465, 0.13);
  if (outerDist <= 0) {
    // Subtle lower 3D rim in darker blue
    if (!maskable && v > 0.36 && sdRoundedRect(u, v - 0.04, 0, 0, 0.465, 0.465, 0.13) > 0) {
      [r, g, b] = C_BLUE_DARK;
    } else {
      [r, g, b] = C_BLUE;
    }
  }

  // Scale inner artwork down slightly for maskable crop safety (80% safe circle)
  const scale = maskable ? 0.78 : 0.96;
  const x = u / scale;
  const y = v / scale;

  // Inner crisp white paper arena tile with navy border
  const tileDist = sdRoundedRect(x, y, 0, 0.015, 0.365, 0.365, 0.1);
  if (tileDist <= 0.018 && tileDist > 0) {
    [r, g, b] = C_NAVY;
  } else if (tileDist <= 0) {
    [r, g, b] = C_WHITE;

    // Vivid captured color-land pockets inside the paper tile!
    // Top-left green territory patch + 3D depth edge
    const greenTop = Math.hypot(x + 0.27, y + 0.24) - 0.22;
    const greenDepth = Math.hypot(x + 0.27, y + 0.20) - 0.22;
    if (greenDepth <= 0) {
      [r, g, b] = C_GREEN_DARK;
    }
    if (greenTop <= 0) {
      [r, g, b] = C_GREEN;
    }

    // Bottom-right vibrant orange territory patch
    const orangePatch = Math.hypot(x - 0.29, y - 0.28) - 0.23;
    if (orangePatch <= 0) {
      [r, g, b] = C_ORANGE;
    }

    // Translucent bright red trail ribbon curving from bottom-left to hero
    const trailDist = distToSegment(x, y, -0.27, 0.22, 0.0, 0.04);
    if (trailDist <= 0.068) {
      const alpha = 0.62;
      r = Math.round(r * (1 - alpha) + C_RED[0] * alpha);
      g = Math.round(g * (1 - alpha) + C_RED[1] * alpha);
      b = Math.round(b * (1 - alpha) + C_RED[2] * alpha);
    }
  }

  // Hero 3D Depth Skirt (shifted downward in Y)
  const skirtDist = sdRoundedRect(x, y, 0.0, 0.115, 0.195, 0.195, 0.06);
  if (skirtDist <= 0) {
    [r, g, b] = C_RED_DARK;
  }

  // Hero Vivid Fiery Red Rounded Square Top Face
  const heroDist = sdRoundedRect(x, y, 0.0, 0.045, 0.195, 0.195, 0.06);
  if (heroDist <= 0) {
    [r, g, b] = C_RED;

    // Expressive Paper.io white eyes + dark pupils
    const leftEye = Math.hypot(x + 0.072, y - 0.015);
    const rightEye = Math.hypot(x - 0.072, y - 0.015);
    if (leftEye <= 0.056 || rightEye <= 0.056) {
      [r, g, b] = C_WHITE;
    }
    const leftPupil = Math.hypot(x + 0.06, y - 0.015);
    const rightPupil = Math.hypot(x - 0.084, y - 0.015);
    if (leftPupil <= 0.028 || rightPupil <= 0.028) {
      [r, g, b] = C_PUPIL;
    }
  }

  // Upright Golden Crown above Hero
  const inCrown = pointInPolygon(x, y, CROWN_POLY);
  const crownEdge = distToPolyOutline(x, y, CROWN_POLY);
  if (inCrown) {
    [r, g, b] = C_YELLOW;
  }
  if (crownEdge <= 0.014) {
    [r, g, b] = C_CROWN_STROKE;
  }

  return [r, g, b, 255];
}

function renderIcon(size, maskable) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 4; // 4x4 supersampling for silky anti-aliased edges
  const invSamples2 = 1 / (samples * samples);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;

      for (let sy = 0; sy < samples; sy++) {
        const v = (py + (sy + 0.5) / samples) / size - 0.5;
        for (let sx = 0; sx < samples; sx++) {
          const u = (px + (sx + 0.5) / samples) / size - 0.5;
          const [sr, sg, sb] = sampleIconColor(u, v, maskable);
          accR += sr;
          accG += sg;
          accB += sb;
        }
      }

      const idx = (py * size + px) * 4;
      rgba[idx] = Math.round(accR * invSamples2);
      rgba[idx + 1] = Math.round(accG * invSamples2);
      rgba[idx + 2] = Math.round(accB * invSamples2);
      rgba[idx + 3] = 255;
    }
  }

  return encodePngRgba(size, size, rgba);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

const specs = [
  { file: 'icon-192.png', size: 192, maskable: false },
  { file: 'icon-512.png', size: 512, maskable: false },
  { file: 'icon-maskable-512.png', size: 512, maskable: true },
  { file: 'apple-touch-icon.png', size: 180, maskable: false },
];

for (const spec of specs) {
  const png = renderIcon(spec.size, spec.maskable);
  const outPath = path.join(OUT_DIR, spec.file);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${spec.file} (${spec.size}x${spec.size}, ${png.length} bytes)`);
}
