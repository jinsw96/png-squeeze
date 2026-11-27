// png-squeeze — rewrite each screenshot as the smallest lossless PNG we can.
// Everything is self-contained: our own PNG reader, our own chunk writer, and Node's zlib.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function decodePng(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  for (let i = 0; i < SIGNATURE.length; i++) {
    if (bytes[i] !== SIGNATURE[i]) throw new Error('not a PNG');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colour = -1;
  let interlace = 0;
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (at + 8 <= bytes.length) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      depth = bytes[at + 16];
      colour = bytes[at + 17];
      interlace = bytes[at + 20];
    } else if (type === 'PLTE') plte = body;
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (depth !== 8 || interlace !== 0 || !(colour in CHANNELS)) throw new Error('unsupported PNG');
  const bpp = CHANNELS[colour];
  let total = 0;
  for (const part of idat) total += part.length;
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const part of idat) {
    merged.set(part, pos);
    pos += part.length;
  }
  const raw = new Uint8Array(require_zlib_inflate(merged));
  const stride = width * bpp;
  const samples = new Uint8Array(height * stride);
  let prevRow = new Uint8Array(stride);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const row = samples.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prevRow[i];
      const c = i >= bpp ? prevRow[i - bpp] : 0;
      let value: number;
      if (filter === 0) value = x;
      else if (filter === 1) value = x + a;
      else if (filter === 2) value = x + b;
      else if (filter === 3) value = x + ((a + b) >> 1);
      else value = x + paeth(a, b, c);
      row[i] = value & 0xff;
    }
    src += stride;
    prevRow = row;
  }
  const rgba = new Uint8Array(width * height * 4);
  const pixels = width * height;
  for (let p = 0, o = 0; p < pixels; p++, o += 4) {
    if (colour === 6) {
      rgba[o] = samples[o]; rgba[o + 1] = samples[o + 1]; rgba[o + 2] = samples[o + 2]; rgba[o + 3] = samples[o + 3];
    } else if (colour === 2) {
      rgba[o] = samples[p * 3]; rgba[o + 1] = samples[p * 3 + 1]; rgba[o + 2] = samples[p * 3 + 2]; rgba[o + 3] = 255;
    } else if (colour === 4) {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = samples[p * 2]; rgba[o + 3] = samples[p * 2 + 1];
    } else if (colour === 0) {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = samples[p]; rgba[o + 3] = 255;
    } else {
      const idx = samples[p];
      const pal = plte as Uint8Array;
      rgba[o] = pal[idx * 3]; rgba[o + 1] = pal[idx * 3 + 1]; rgba[o + 2] = pal[idx * 3 + 2];
      rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

function require_zlib_inflate(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(inflateSync(bytes));
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function filterRow(type: number, cur: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = cur.length;
  for (let i = 0; i < n; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev === null ? 0 : prev[i];
    const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
    let predictor: number;
    if (type === 0) predictor = 0;
    else if (type === 1) predictor = a;
    else if (type === 2) predictor = b;
    else if (type === 3) predictor = (a + b) >> 1;
    else predictor = paeth(a, b, c);
    out[i] = (cur[i] - predictor) & 0xff;
  }
}

function filtered(samples: Uint8Array, width: number, height: number, bpp: number, choose: number | 'minsum'): Uint8Array {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    let type = typeof choose === 'number' ? choose : 0;
    if (choose === 'minsum') {
      let best = Infinity;
      for (let t = 0; t < 5; t++) {
        filterRow(t, cur, prev, bpp, trial[t]);
        let sum = 0;
        for (let i = 0; i < stride; i++) {
          const v = trial[t][i];
          sum += v < 128 ? v : 256 - v;
        }
        if (sum < best) {
          best = sum;
          type = t;
        }
      }
      raw.set(trial[type], y * (stride + 1) + 1);
    } else {
      filterRow(type, cur, prev, bpp, raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    }
    raw[y * (stride + 1)] = type;
  }
  return raw;
}

type Samples = { data: Uint8Array; bpp: number; colourType: number; plte?: Uint8Array; trns?: Uint8Array };

function chunkOf(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function pngOf(width: number, height: number, s: Samples, idat: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = s.colourType;
  const parts: Uint8Array[] = [SIGNATURE, chunkOf('IHDR', ihdr)];
  if (s.plte) parts.push(chunkOf('PLTE', s.plte));
  if (s.trns) parts.push(chunkOf('tRNS', s.trns));
  parts.push(chunkOf('IDAT', idat), chunkOf('IEND', new Uint8Array(0)));
  let size = 0;
  for (const part of parts) size += part.length;
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function paletteOf(rgba: Uint8Array, width: number, height: number): Samples | null {
  const index = new Map<number, number>();
  const colours: number[] = [];
  for (let p = 0; p < rgba.length; p += 4) {
    const key = ((rgba[p] << 24) | (rgba[p + 1] << 16) | (rgba[p + 2] << 8) | rgba[p + 3]) >>> 0;
    if (!index.has(key)) {
      if (colours.length === 256) return null;
      index.set(key, colours.length);
      colours.push(key);
    }
  }
  const data = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < rgba.length; p += 4, i++) {
    data[i] = index.get(((rgba[p] << 24) | (rgba[p + 1] << 16) | (rgba[p + 2] << 8) | rgba[p + 3]) >>> 0) as number;
  }
  const plte = new Uint8Array(colours.length * 3);
  const alpha = new Uint8Array(colours.length).fill(255);
  for (let i = 0; i < colours.length; i++) {
    const c = colours[i];
    plte[i * 3] = (c >>> 24) & 255;
    plte[i * 3 + 1] = (c >>> 16) & 255;
    plte[i * 3 + 2] = (c >>> 8) & 255;
    alpha[i] = c & 255;
  }
  let last = alpha.length - 1;
  while (last >= 0 && alpha[last] === 255) last--;
  return { data, bpp: 1, colourType: 3, plte, trns: last >= 0 ? alpha.slice(0, last + 1) : undefined };
}

function plainOf(rgba: Uint8Array, width: number, height: number): Samples {
  let grey = true;
  let opaque = true;
  for (let p = 0; p < rgba.length; p += 4) {
    if (rgba[p] !== rgba[p + 1] || rgba[p + 1] !== rgba[p + 2]) grey = false;
    if (rgba[p + 3] !== 255) opaque = false;
    if (!grey && !opaque) break;
  }
  const pixels = width * height;
  if (grey) {
    if (opaque) {
      const data = new Uint8Array(pixels);
      for (let p = 0, i = 0; p < rgba.length; p += 4, i++) data[i] = rgba[p];
      return { data, bpp: 1, colourType: 0 };
    }
    const data = new Uint8Array(pixels * 2);
    for (let p = 0, i = 0; p < rgba.length; p += 4, i += 2) {
      data[i] = rgba[p];
      data[i + 1] = rgba[p + 3];
    }
    return { data, bpp: 2, colourType: 4 };
  }
  if (opaque) {
    const data = new Uint8Array(pixels * 3);
    for (let p = 0, i = 0; p < rgba.length; p += 4, i += 3) {
      data[i] = rgba[p];
      data[i + 1] = rgba[p + 1];
      data[i + 2] = rgba[p + 2];
    }
    return { data, bpp: 3, colourType: 2 };
  }
  return { data: rgba, bpp: 4, colourType: 6 };
}

function encode(s: Samples, width: number, height: number): Uint8Array {
  const choices: (number | 'minsum')[] = s.colourType === 3 ? ['minsum', 0, 1, 2] : ['minsum', 0, 1, 2, 3, 4];
  let best: Uint8Array | null = null;
  for (const choice of choices) {
    const raw = filtered(s.data, width, height, s.bpp, choice);
    for (const strategy of [0, 1]) for (const memLevel of [7, 9]) {
      const z = new Uint8Array(deflateSync(raw, { level: 9, memLevel, strategy, chunkSize: 64 * 1024 }));
      if (best === null || z.length < best.length) best = z;
    }
  }
  return pngOf(width, height, s, best as Uint8Array);
}

for (const id of readdirSync(IN_DIR).sort()) {
  const source = new Uint8Array(readFileSync(join(IN_DIR, id, 'image.png')));
  const image = decodePng(source);
  const candidates: Samples[] = [];
  const palette = paletteOf(image.rgba, image.width, image.height);
  if (palette) candidates.push(palette);
  candidates.push(plainOf(image.rgba, image.width, image.height));
  let best: Uint8Array | null = null;
  for (const candidate of candidates) {
    const png = encode(candidate, image.width, image.height);
    if (best === null || png.length < best.length) best = png;
  }
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'image.png'), best as Uint8Array);
}
