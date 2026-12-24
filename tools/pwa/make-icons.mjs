/**
 * Иконки PWA без зависимостей: рисуем ночное небо с золотым полумесяцем и
 * звёздочкой, кодируем PNG вручную (zlib из Node). Запуск:
 * `node tools/pwa/make-icons.mjs`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const OUT = fileURLToPath(new URL('../../apps/web/public/icons/', import.meta.url));

const BACKGROUND = [11, 11, 18];
const GOLD = [232, 182, 76];
const GOLD_DIM = [214, 163, 62];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function mix(base, color, alpha) {
  return [
    Math.round(base[0] + (color[0] - base[0]) * alpha),
    Math.round(base[1] + (color[1] - base[1]) * alpha),
    Math.round(base[2] + (color[2] - base[2]) * alpha),
  ];
}

/** Покрытие пикселя кругом с центром (cx, cy) и радиусом r (антиалиасинг). */
function coverage(px, py, cx, cy, r) {
  const distance = Math.hypot(px - cx, py - cy);
  return Math.max(0, Math.min(1, r - distance + 0.5));
}

function draw(size, padding) {
  const pixels = Buffer.alloc(size * size * 4);
  const inner = size * (1 - 2 * padding);
  const offset = size * padding;
  const moonR = inner * 0.3;
  const moonX = offset + inner * 0.46;
  const moonY = offset + inner * 0.54;
  const biteR = inner * 0.27;
  const biteX = moonX + inner * 0.17;
  const biteY = moonY - inner * 0.12;
  const starR = inner * 0.05;
  const starX = offset + inner * 0.78;
  const starY = offset + inner * 0.26;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      let color = BACKGROUND;

      const moon = coverage(px, py, moonX, moonY, moonR);
      const bite = coverage(px, py, biteX, biteY, biteR);
      const crescent = Math.max(0, Math.min(1, moon - bite));
      if (crescent > 0) {
        color = mix(color, GOLD, crescent);
      }

      const star = coverage(px, py, starX, starY, starR);
      if (star > 0) {
        color = mix(color, GOLD_DIM, star);
      }

      const index = (y * size + x) * 4;
      pixels[index] = color[0];
      pixels[index + 1] = color[1];
      pixels[index + 2] = color[2];
      pixels[index + 3] = 255;
    }
  }

  return encodePng(size, pixels);
}

mkdirSync(OUT, { recursive: true });
const files = [
  ['icon-192.png', 192, 0.1],
  ['icon-512.png', 512, 0.1],
  ['maskable-512.png', 512, 0.2],
  ['apple-touch-icon.png', 180, 0.1],
  ['favicon-64.png', 64, 0.08],
];
for (const [name, size, padding] of files) {
  writeFileSync(new URL(name, `file:///${OUT.replace(/\\/g, '/')}`), draw(size, padding));
  console.log(`иконка: ${name} (${size}×${size})`);
}
