// png-squeeze: rewrite every screenshot as the smallest lossless PNG we can,
// with colour-type reduction, per-row filter search and a few zlib settings.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { decodePng, pngOf, ihdrOf, filterImage } from './png.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

type Samples = { data: Uint8Array; bpp: number; colourType: number; plte?: Uint8Array; trns?: Uint8Array };

function paletteOf(rgba: Uint8Array, w: number, h: number): Samples | null {
  const seen = new Map<number, number>();
  const order: number[] = [];
  for (let p = 0; p < rgba.length; p += 4) {
    const c = ((rgba[p] << 24) | (rgba[p + 1] << 16) | (rgba[p + 2] << 8) | rgba[p + 3]) >>> 0;
    if (!seen.has(c)) {
      if (seen.size === 256) return null;
      seen.set(c, seen.size);
      order.push(c);
    }
  }
  const data = new Uint8Array(w * h);
  for (let p = 0, i = 0; p < rgba.length; p += 4, i++) {
    const c = ((rgba[p] << 24) | (rgba[p + 1] << 16) | (rgba[p + 2] << 8) | rgba[p + 3]) >>> 0;
    data[i] = seen.get(c) as number;
  }
  const plte = new Uint8Array(order.length * 3);
  const alphas = new Uint8Array(order.length).fill(255);
  for (let i = 0; i < order.length; i++) {
    const c = order[i];
    plte[i * 3] = (c >>> 24) & 255;
    plte[i * 3 + 1] = (c >>> 16) & 255;
    plte[i * 3 + 2] = (c >>> 8) & 255;
    alphas[i] = c & 255;
  }
  let last = alphas.length - 1;
  while (last >= 0 && alphas[last] === 255) last--;
  const trns = last >= 0 ? alphas.slice(0, last + 1) : undefined;
  return { data, bpp: 1, colourType: 3, plte, trns };
}

function plainSamples(rgba: Uint8Array, w: number, h: number): Samples {
  let grey = true;
  let opaque = true;
  for (let p = 0; p < rgba.length; p += 4) {
    if (rgba[p] !== rgba[p + 1] || rgba[p + 1] !== rgba[p + 2]) { grey = false; }
    if (rgba[p + 3] !== 255) { opaque = false; }
    if (!grey && !opaque) break;
  }
  const n = w * h;
  if (grey && opaque) {
    const data = new Uint8Array(n);
    for (let p = 0, i = 0; p < rgba.length; p += 4, i++) data[i] = rgba[p];
    return { data, bpp: 1, colourType: 0 };
  }
  if (grey) {
    const data = new Uint8Array(n * 2);
    for (let p = 0, i = 0; p < rgba.length; p += 4, i += 2) { data[i] = rgba[p]; data[i + 1] = rgba[p + 3]; }
    return { data, bpp: 2, colourType: 4 };
  }
  if (opaque) {
    const data = new Uint8Array(n * 3);
    for (let p = 0, i = 0; p < rgba.length; p += 4, i += 3) { data[i] = rgba[p]; data[i + 1] = rgba[p + 1]; data[i + 2] = rgba[p + 2]; }
    return { data, bpp: 3, colourType: 2 };
  }
  return { data: rgba, bpp: 4, colourType: 6 };
}

const ZHDR = (z: Uint8Array): Uint8Array => z;

function pack(s: Samples, w: number, h: number): Uint8Array {
  const filters: (number | 'minsum')[] = s.colourType === 3 ? ['minsum', 2, 1, 0] : ['minsum', 0, 1, 2, 3, 4];
  let best: Uint8Array | null = null;
  for (const f of filters) {
    const raw = filterImage(s.data, w, h, s.bpp, f);
    for (const strategy of [0, 1]) {
      const z = new Uint8Array(deflateSync(raw, { level: 9, memLevel: 8, strategy, chunkSize: 64 * 1024 }));
      if (best === null || z.length < best.length) best = z;
    }
  }
  const chunks: [string, Uint8Array][] = [['IHDR', ihdrOf(w, h, s.colourType)]];
  if (s.plte) chunks.push(['PLTE', s.plte]);
  if (s.trns) chunks.push(['tRNS', s.trns]);
  chunks.push(['IDAT', ZHDR(best as Uint8Array)], ['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  if (!image.ok) throw new Error(`${id}: ${image.why}`);
  const { rgba, width, height } = image;
  const candidates: Samples[] = [];
  const pal = paletteOf(rgba, width, height);
  if (pal) candidates.push(pal);
  candidates.push(plainSamples(rgba, width, height));
  let best: Uint8Array | null = null;
  for (const c of candidates) {
    const out = pack(c, width, height);
    if (best === null || out.length < best.length) best = out;
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), best as Uint8Array);
}
