import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import pngToIco from 'png-to-ico';

const require = createRequire(import.meta.url);
const pngToIcoPkgPath = require.resolve('png-to-ico/package.json');
const pngToIcoRequire = createRequire(pngToIcoPkgPath);
const { PNG } = pngToIcoRequire('pngjs');

const ROOT = process.cwd();
const SOURCE_LOGO = fs.existsSync(path.join(ROOT, 'public', 'mostakbal-logo.png'))
  ? path.join(ROOT, 'public', 'mostakbal-logo.png')
  : path.join(ROOT, 'public', 'awlad-selim-logo.png');
const BUILD_DIR = path.join(ROOT, 'build');
const OUT_PNG = path.join(BUILD_DIR, 'icon.png');
const OUT_ICO = path.join(BUILD_DIR, 'icon.ico');

function containToSquarePng(srcPng, size = 512) {
  const dst = new PNG({ width: size, height: size, fill: true });
  dst.data.fill(0);

  const scale = Math.min(size / srcPng.width, size / srcPng.height);
  const targetW = Math.max(1, Math.round(srcPng.width * scale));
  const targetH = Math.max(1, Math.round(srcPng.height * scale));
  const offsetX = Math.floor((size - targetW) / 2);
  const offsetY = Math.floor((size - targetH) / 2);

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

      const dstIdx = ((y + offsetY) * size + (x + offsetX)) * 4;
      for (let c = 0; c < 4; c++) {
        const v0 = srcPng.data[i00 + c] * (1 - fx) + srcPng.data[i10 + c] * fx;
        const v1 = srcPng.data[i01 + c] * (1 - fx) + srcPng.data[i11 + c] * fx;
        dst.data[dstIdx + c] = Math.round(v0 * (1 - fy) + v1 * fy);
      }
    }
  }

  return PNG.sync.write(dst);
}

async function main() {
  if (!fs.existsSync(SOURCE_LOGO)) {
    throw new Error(`Missing source logo: ${SOURCE_LOGO}`);
  }

  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const raw = fs.readFileSync(SOURCE_LOGO);
  const srcPng = PNG.sync.read(raw);
  const squarePngBuffer = containToSquarePng(srcPng, 512);
  fs.writeFileSync(OUT_PNG, squarePngBuffer);

  const icoBuffer = await pngToIco(squarePngBuffer);
  fs.writeFileSync(OUT_ICO, icoBuffer);

  console.log(
    `Generated Windows icons cleanly: ${path.relative(ROOT, OUT_PNG)} (${squarePngBuffer.length} bytes), ${path.relative(ROOT, OUT_ICO)} (${icoBuffer.length} bytes)`
  );
}

main().catch((err) => {
  console.error('[generate-win-icon] Error:', err);
  process.exit(1);
});
