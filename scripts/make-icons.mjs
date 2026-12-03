// Gera os ícones do YTA (app, instalador, atalhos, bandeja, notificações e extensão) sem
// dependências: quadrado arredondado preto com a seta de download em branco — a mesma marca do app
// 2.0 (ui.jsx > Mark: cantos de 27%, seta de traço arredondado em 55% do quadrado). Cada tamanho é
// desenhado à parte (nos pequenos a seta cresce e engrossa para não sumir) e rasterizado com
// supersampling; o .ico junta todos, para o Windows nunca reduzir um ícone grande.
// Uso: node scripts/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const BG = [0x0f, 0x10, 0x12]; // o fundo do tema escuro (--color-bg-base)
const FG = [0xff, 0xff, 0xff];

// A seta do app, no viewBox 0..24 do ícone do lucide: haste, ponta e a barra embaixo.
const SEGMENTS = [
  [12, 4, 12, 15],
  [7, 10, 12, 15],
  [12, 15, 17, 10],
  [6, 20, 18, 20],
];

/** Proporções por tamanho: a seta da marca (55%, traço 2,6) e, nos pequenos, maior e mais grossa. */
function style(size) {
  if (size <= 20) return { glyph: 0.7, stroke: 3.2 };
  if (size <= 32) return { glyph: 0.64, stroke: 3 };
  if (size <= 48) return { glyph: 0.6, stroke: 2.8 };
  return { glyph: 0.55, stroke: 2.6 };
}

function distToSegment(px, py, [x1, y1, x2, y2]) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Cor no ponto (0..1, 0..1) do ícone, ou null fora do quadrado arredondado. */
function shapeAt(x, y, { glyph, stroke }) {
  const r = 0.27;
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) return null;
  // ponto no viewBox 0..24 da seta, centrada
  const gx = ((x - (1 - glyph) / 2) / glyph) * 24;
  const gy = ((y - (1 - glyph) / 2) / glyph) * 24;
  const onArrow = SEGMENTS.some((s) => distToSegment(gx, gy, s) <= stroke / 2);
  return onArrow ? FG : BG;
}

/** RGBA do tamanho pedido (8×8 amostras por pixel); dim < 1 apaga (extensão desligada). */
function render(size, dim = 1) {
  const ss = 8;
  const st = style(size);
  const px = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let pxi = 0; pxi < size; pxi++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const c = shapeAt((pxi + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size, st);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a += 1; }
        }
      }
      const i = (py * size + pxi) * 4;
      px[i] = a ? Math.round(r / a) : 0;
      px[i + 1] = a ? Math.round(g / a) : 0;
      px[i + 2] = a ? Math.round(b / a) : 0;
      px[i + 3] = Math.round((a / (ss * ss)) * 255 * dim);
    }
  }
  return px;
}

/* ---------- PNG ---------- */
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const byte of buf) {
    c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8 bits, RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- ICO ----------
 * Até 48 px em bitmap clássico (BGRA de baixo para cima + máscara AND), que todo leitor de ícone do
 * Windows entende; de 64 px para cima em PNG (o 256 em bitmap teria 256 KB). */
function bmpEntry(size, rgba) {
  const rowMask = Math.ceil(size / 32) * 4;
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // cor + máscara
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(size * size * 4 + rowMask * size, 20);
  const pixels = Buffer.alloc(size * size * 4);
  const mask = Buffer.alloc(rowMask * size);
  for (let y = 0; y < size; y++) {
    const row = size - 1 - y; // de baixo para cima
    for (let x = 0; x < size; x++) {
      const s = (y * size + x) * 4;
      const d = (row * size + x) * 4;
      pixels[d] = rgba[s + 2];
      pixels[d + 1] = rgba[s + 1];
      pixels[d + 2] = rgba[s];
      pixels[d + 3] = rgba[s + 3];
      if (rgba[s + 3] === 0) mask[row * rowMask + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([header, pixels, mask]);
}
function ico(sizes) {
  const images = sizes.map((size) => {
    const rgba = render(size);
    return { size, data: size >= 64 ? png(size, rgba) : bmpEntry(size, rgba) };
  });
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2); // ícone
  head.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = head.length + dir.length;
  images.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size;
    dir[o + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, o + 4); // planos
    dir.writeUInt16LE(32, o + 6); // bits por pixel
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([head, dir, ...images.map((i) => i.data)]);
}

/* ---------- Arquivos ---------- */
// Todos os tamanhos que o Windows pede (100% a 200% de escala): atalhos, barra de tarefas, Explorer.
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const icoData = ico(ICO_SIZES);
const files = {
  'build/icon.ico': icoData, // exe, instalador, atalhos (electron-builder > win.icon)
  'build/icon.png': png(256, render(256)),
  'electron/icon.ico': icoData, // bandeja e janelas (o Windows escolhe o tamanho certo)
  'electron/icon.png': png(96, render(96)), // notificações do Windows
  'extension/icons/16.png': png(16, render(16)),
  'extension/icons/32.png': png(32, render(32)),
  'extension/icons/48.png': png(48, render(48)),
  'extension/icons/128.png': png(128, render(128)),
  // Extensão desligada pela chave geral do popup: o mesmo ícone, apagado.
  'extension/icons/off-16.png': png(16, render(16, 0.4)),
  'extension/icons/off-32.png': png(32, render(32, 0.4)),
};
for (const [file, data] of Object.entries(files)) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  console.log(`${file} (${data.length} bytes)`);
}
