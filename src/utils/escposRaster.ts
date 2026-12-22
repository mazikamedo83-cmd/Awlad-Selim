/**
 * Pure TypeScript ESC/POS Raster Bit-Image encoder for Xprinter XP-Q805K (203 DPI).
 *
 * IMPORTANT: Arabic text is NEVER sent as raw unshaped code-page bytes.
 * Instead, the Chromium/WebView-rendered receipt (with native Arabic shaping,
 * BiDi, RTL, logos, mixed AR/EN, and decimals) is converted to a 1-bit monochrome
 * bitmap and emitted via standard ESC/POS `GS v 0` raster command + safe auto-cut.
 */

export interface EscPosRasterInput {
  /** Pixel width of the raster canvas (padded/aligned to multiple of 8 internally) */
  width: number;
  /** Pixel height of the raster canvas */
  height: number;
  /** RGBA pixel buffer of length width * height * 4 */
  rgba: Uint8ClampedArray | Uint8Array;
  /** Luminance threshold (0-255); higher = darker thermal print */
  threshold?: number;
  /** Thermal density level (1=light, 2=normal, 3=dark, 4=extra dark) */
  density?: 1 | 2 | 3 | 4;
  /** Number of blank feed lines before cut */
  feedLines?: number;
  /** Append partial/full auto-cutter command (`GS V 66 0`) */
  autoCut?: boolean;
  /** Number of copies to emit (1 - 5) */
  copies?: number;
  /** Max stripe height per `GS v 0` chunk to stay safely inside XP-Q805K RAM buffer */
  stripeHeight?: number;
}

export function densityToThreshold(density: 1 | 2 | 3 | 4): number {
  switch (density) {
    case 1:
      return 145;
    case 3:
      return 205;
    case 4:
      return 225;
    case 2:
    default:
      return 180;
  }
}

export function encodeRgbaToEscPosRaster(input: EscPosRasterInput): Uint8Array {
  const width = Math.max(8, Math.floor(input.width));
  const height = Math.max(1, Math.floor(input.height));
  const bytesPerRow = Math.ceil(width / 8);
  const threshold = input.threshold ?? densityToThreshold(input.density ?? 2);
  const feedLines = Math.max(0, Math.min(12, Math.floor(input.feedLines ?? 4)));
  const copies = Math.max(1, Math.min(5, Math.floor(input.copies ?? 1)));
  const stripeHeight = Math.max(8, Math.min(256, Math.floor(input.stripeHeight ?? 128)));

  // Convert RGBA to 1-bit packed monochrome buffer (1 = black dot, 0 = white)
  const packed = new Uint8Array(bytesPerRow * height);
  const rgba = input.rgba;
  for (let y = 0; y < height; y++) {
    const rowOffset = y * bytesPerRow;
    const srcRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      const i = srcRow + x * 4;
      const a = rgba[i + 3];
      // Transparent pixels behave as white thermal paper
      if (a < 128) continue;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      // ITU-R BT.601 perceived luminance
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < threshold) {
        packed[rowOffset + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  // Build single-copy command buffer:
  // ESC @ (init) + GS v 0 stripes + ESC d n (feed) + GS V 66 0 (auto-cut)
  const chunks: number[] = [];

  // ESC @ — Initialize printer buffer
  chunks.push(0x1b, 0x40);

  // ESC a 1 — Center align raster image across roll
  chunks.push(0x1b, 0x61, 0x01);

  const xL = bytesPerRow & 0xff;
  const xH = (bytesPerRow >> 8) & 0xff;

  for (let yStart = 0; yStart < height; yStart += stripeHeight) {
    const sliceH = Math.min(stripeHeight, height - yStart);
    const yL = sliceH & 0xff;
    const yH = (sliceH >> 8) & 0xff;
    // GS v 0 m xL xH yL yH d1...dk  (m=0 normal 203x203 DPI)
    chunks.push(0x1d, 0x76, 0x30, 0x00, xL, xH, yL, yH);
    const startByte = yStart * bytesPerRow;
    const endByte = (yStart + sliceH) * bytesPerRow;
    for (let bi = startByte; bi < endByte; bi++) {
      chunks.push(packed[bi]);
    }
  }

  // ESC d n — Feed paper past tear/cutter blade so final line is NEVER clipped
  if (feedLines > 0) {
    chunks.push(0x1b, 0x64, feedLines);
  }

  // GS V 66 0 — Feed and partial/full cut (standard Xprinter XP-Q805K auto-cutter)
  if (input.autoCut !== false) {
    chunks.push(0x1d, 0x56, 0x42, 0x00);
  }

  if (copies === 1) {
    return new Uint8Array(chunks);
  }

  const singleCopy = new Uint8Array(chunks);
  const full = new Uint8Array(singleCopy.length * copies);
  for (let c = 0; c < copies; c++) {
    full.set(singleCopy, c * singleCopy.length);
  }
  return full;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}
