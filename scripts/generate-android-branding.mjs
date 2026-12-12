import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pngToIcoPkgPath = require.resolve('png-to-ico/package.json');
const pngToIcoRequire = createRequire(pngToIcoPkgPath);
const { PNG } = pngToIcoRequire('pngjs');

const ROOT = process.cwd();
const SOURCE_LOGO = path.join(ROOT, 'public', 'mostakbal-logo.png');
const RES_DIR = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');

function containToCanvas(srcPng, width, height, { paddingRatio = 0.08, bgRgba = null } = {}) {
  const dst = new PNG({ width, height, fill: true });
  if (bgRgba) {
    for (let i = 0; i < dst.data.length; i += 4) {
      dst.data[i] = bgRgba[0];
      dst.data[i + 1] = bgRgba[1];
      dst.data[i + 2] = bgRgba[2];
      dst.data[i + 3] = bgRgba[3];
    }
  } else {
    dst.data.fill(0);
  }

  const availW = Math.max(1, width * (1 - paddingRatio * 2));
  const availH = Math.max(1, height * (1 - paddingRatio * 2));
  const scale = Math.min(availW / srcPng.width, availH / srcPng.height);
  const targetW = Math.max(1, Math.round(srcPng.width * scale));
  const targetH = Math.max(1, Math.round(srcPng.height * scale));
  const offsetX = Math.floor((width - targetW) / 2);
  const offsetY = Math.floor((height - targetH) / 2);

  for (let y = 0; y < targetH; y++) {
    const srcY = ((y + 0.5) / targetH) * srcPng.height - 0.5;
    const y0 = Math.max(0, Math.min(srcPng.height - 1, Math.floor(srcY)));
    const y1 = Math.max(0, Math.min(srcPng.height - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, srcY - y0));

    for (let x = 0; x < targetW; x++) {
      const srcX = ((x + 0.5) / targetW) * srcPng.width - 0.5;
      const x0 = Math.max(0, Math.min(srcPng.width - 1, Math.floor(srcX)));
      const x1 = Math.max(0, Math.min(srcPng.width - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, srcX - x0));

      const i00 = (y0 * srcPng.width + x0) * 4;
      const i10 = (y0 * srcPng.width + x1) * 4;
      const i01 = (y1 * srcPng.width + x0) * 4;
      const i11 = (y1 * srcPng.width + x1) * 4;

      const sr =
        (srcPng.data[i00] * (1 - fx) + srcPng.data[i10] * fx) * (1 - fy) +
        (srcPng.data[i01] * (1 - fx) + srcPng.data[i11] * fx) * fy;
      const sg =
        (srcPng.data[i00 + 1] * (1 - fx) + srcPng.data[i10 + 1] * fx) * (1 - fy) +
        (srcPng.data[i01 + 1] * (1 - fx) + srcPng.data[i11 + 1] * fx) * fy;
      const sb =
        (srcPng.data[i00 + 2] * (1 - fx) + srcPng.data[i10 + 2] * fx) * (1 - fy) +
        (srcPng.data[i01 + 2] * (1 - fx) + srcPng.data[i11 + 2] * fx) * fy;
      const sa =
        (srcPng.data[i00 + 3] * (1 - fx) + srcPng.data[i10 + 3] * fx) * (1 - fy) +
        (srcPng.data[i01 + 3] * (1 - fx) + srcPng.data[i11 + 3] * fx) * fy;

      const dstIdx = ((y + offsetY) * width + (x + offsetX)) * 4;
      if (bgRgba) {
        const alpha = sa / 255;
        dst.data[dstIdx] = Math.round(sr * alpha + bgRgba[0] * (1 - alpha));
        dst.data[dstIdx + 1] = Math.round(sg * alpha + bgRgba[1] * (1 - alpha));
        dst.data[dstIdx + 2] = Math.round(sb * alpha + bgRgba[2] * (1 - alpha));
        dst.data[dstIdx + 3] = 255;
      } else {
        dst.data[dstIdx] = Math.round(sr);
        dst.data[dstIdx + 1] = Math.round(sg);
        dst.data[dstIdx + 2] = Math.round(sb);
        dst.data[dstIdx + 3] = Math.round(sa);
      }
    }
  }

  return PNG.sync.write(dst);
}

function main() {
  if (!fs.existsSync(SOURCE_LOGO)) {
    throw new Error(`Missing source logo: ${SOURCE_LOGO}`);
  }
  const srcPng = PNG.sync.read(fs.readFileSync(SOURCE_LOGO));
  let updatedCount = 0;

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.name.endsWith('.png')) continue;
      if (
        entry.name === 'ic_launcher.png' ||
        entry.name === 'ic_launcher_round.png' ||
        entry.name === 'ic_launcher_foreground.png' ||
        entry.name === 'splash.png'
      ) {
        const existing = PNG.sync.read(fs.readFileSync(fullPath));
        const isForeground = entry.name === 'ic_launcher_foreground.png';
        const isSplash = entry.name === 'splash.png';
        const buf = containToCanvas(srcPng, existing.width, existing.height, {
          paddingRatio: isForeground ? 0.16 : isSplash ? 0.14 : 0.06,
          bgRgba: isForeground ? null : [255, 255, 255, 255],
        });
        fs.writeFileSync(fullPath, buf);
        updatedCount += 1;
      }
    }
  };

  if (fs.existsSync(RES_DIR)) {
    walk(RES_DIR);
  }
  console.log(`Updated ${updatedCount} Android icon & splash PNG assets cleanly from ${path.relative(ROOT, SOURCE_LOGO)}.`);
}

main();
