// Knitting, drawn stitch by stitch on a canvas. One renderer makes the sweater the page is "made of", the
// knitted numerals, and the Nutcracker emblem. Every motif is a small hand-drawn bitmap; each cell becomes one
// V-shaped stitch, so the pattern has the grain of real knitwear instead of flat pixels.

// The ground yarns keep their first names (pine, moss) from the green sweater; they are black and grey wool now.
export const YARN = {
  pine: "#1d1d21", pineDeep: "#0a0a0c", moss: "#45454c", sage: "#b9b6af", snow: "#f4f1ea",
  berry: "#d92f3d", berryDeep: "#8f2530", gold: "#f3bf45", coal: "#0c0c0e", skin: "#f2c8a6", ink: "#16121a",
};
type Yarn = keyof typeof YARN;

/** Lighten (amt > 0) or darken a hex colour, to give the wool some grain. */
function tint(hex: string, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v + (amt > 0 ? (255 - v) * amt : v * amt))));
  return `rgb(${ch(n >> 16)} ${ch((n >> 8) & 255)} ${ch(n & 255)})`;
}
const shades = new Map<string, string[]>();
function grain(hex: string, col: number, row: number): string {
  let s = shades.get(hex);
  if (!s) shades.set(hex, (s = [tint(hex, -0.09), hex, tint(hex, 0.07), hex]));
  return s[(col * 7 + row * 13 + ((col * row) % 5)) & 3];
}

/** One knit stitch: a V whose arms lean into the cell. */
function stitch(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string) {
  g.strokeStyle = color;
  g.beginPath();
  g.moveTo(x + w * 0.2, y + h * 0.08);
  g.lineTo(x + w * 0.5, y + h * 0.9);
  g.lineTo(x + w * 0.8, y + h * 0.08);
  g.stroke();
}

// ---- motifs ----------------------------------------------------------------------------------------
// "." is the body colour; any other character picks a yarn from the band's palette.

const SNOWFLAKE = [
  "......w......", "...w..w..w...", "....w.w.w....", ".w...www...w.", "..w.wwwww.w..", "...wwwwwww...", "wwwwwwwwwwwww",
  "...wwwwwww...", "..w.wwwww.w..", ".w...www...w.", "....w.w.w....", "...w..w..w...", "......w......",
];
const REINDEER = [
  "..........w.w...", ".........w.w.w..", "..........www...", "...........ww...", "...........www..", "...........wwwr.",
  "..wwwwwwwwwww...", ".wwwwwwwwwwww...", "wwwwwwwwwwww....", ".wwwwwwwwwww....", ".ww.ww...ww.ww..", ".ww.ww...ww.ww..", ".ww.ww...ww.ww..",
];
const TREE = [
  "....y....", "....w....", "...www...", "..wwwww..", "...www...", "..wwwww..", ".wwwwwww.", "..wwwww..", ".wwwwwww.", "wwwwwwwww", "....w....",
];
const DIAMOND = ["...w...", "..www..", ".ww.ww.", "ww.r.ww", ".ww.ww.", "..www..", "...w..."];
const ZIGZAG = ["..w...", ".w.w..", "w...w."];
const DOTS = ["w...", "....", "..w.", "...."];

type Band = { rows: number; at: (col: number, row: number) => string; map: Record<string, Yarn> };
const tile = (bmp: string[], gap: number, map: Record<string, Yarn>, shift = 0): Band => ({
  rows: bmp.length, map,
  at: (c, r) => {
    const x = (((c + shift) % (bmp[0].length + gap)) + bmp[0].length + gap) % (bmp[0].length + gap);
    return x < bmp[0].length ? bmp[r][x] : ".";
  },
});
const stripe = (ch: string, map: Record<string, Yarn>, rows = 1): Band => ({ rows, map, at: () => ch });
const blank = (rows: number): Band => ({ rows, map: {}, at: () => "." });

/** The sweater, top to bottom: black wool, white motifs, red trim. It repeats down the page. */
const SWEATER: Band[] = [
  stripe("r", { r: "berry" }, 2), stripe("w", { w: "snow" }), stripe("r", { r: "berry" }), blank(2),
  tile(ZIGZAG, 0, { w: "snow" }), blank(3),
  tile(SNOWFLAKE, 5, { w: "sage" }), blank(3),
  tile(DOTS, 0, { w: "moss" }), blank(1),
  tile(ZIGZAG, 0, { w: "berry" }), tile(ZIGZAG, 0, { w: "moss" }, 3), blank(3),
  tile(REINDEER, 8, { w: "sage", r: "berry" }), blank(3),
  stripe("w", { w: "moss" }), stripe("r", { r: "berryDeep" }), stripe("w", { w: "moss" }), blank(3),
  tile(TREE, 4, { w: "sage", y: "berry" }, 2), blank(3),
  tile(DIAMOND, 3, { w: "moss", r: "berry" }), blank(3),
];
const SWEATER_ROWS = SWEATER.reduce((n, b) => n + b.rows, 0);

/** Fill a canvas with the sweater. `cell` is one stitch's width in CSS px. */
export function drawSweater(canvas: HTMLCanvasElement, cell = 10) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext("2d");
  if (!g) return;
  g.scale(dpr, dpr);
  g.fillStyle = YARN.pineDeep;
  g.fillRect(0, 0, w, h);
  g.lineCap = "round";
  g.lineJoin = "round";
  const step = cell * 0.8, tall = cell * 1.12;
  g.lineWidth = cell * 0.4;
  const cols = Math.ceil(w / cell) + 1, rows = Math.ceil(h / step) + 1;
  for (let r = 0; r < rows; r++) {
    let local = r % SWEATER_ROWS, band = SWEATER[0];
    for (const b of SWEATER) {
      if (local < b.rows) { band = b; break; }
      local -= b.rows;
    }
    for (let c = 0; c < cols; c++) {
      const ch = band.at(c, local);
      const yarn = ch === "." ? YARN.pine : YARN[band.map[ch] ?? "pine"];
      stitch(g, c * cell - cell * 0.5, r * step - step * 0.3, cell, tall, grain(yarn, c, r));
    }
  }
}

/** Knit a small bitmap onto its own canvas. `map` turns each character into a yarn; "." is left open. */
export function knitBitmap(bmp: string[], map: Record<string, string>, cell: number, ground?: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  paintBitmap(canvas, bmp, map, cell, ground);
  return canvas;
}
export function paintBitmap(canvas: HTMLCanvasElement, bmp: string[], map: Record<string, string>, cell: number, ground?: string) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2), step = cell * 0.8, tall = cell * 1.12;
  const w = bmp[0].length * cell, h = bmp.length * step + (tall - step);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const g = canvas.getContext("2d");
  if (!g) return;
  g.scale(dpr, dpr);
  g.lineCap = "round";
  g.lineJoin = "round";
  g.lineWidth = cell * 0.42;
  bmp.forEach((line, r) => {
    for (let c = 0; c < line.length; c++) {
      const color = line[c] === "." ? ground : map[line[c]];
      if (color) stitch(g, c * cell, r * step, cell, tall, grain(color, c, r));
    }
  });
}

// ---- knitted numerals ------------------------------------------------------------------------------

const DIGITS: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
};
/** A number as a knitted patch: snow stitches on a coloured ground, with a one-stitch margin. */
export function numberBitmap(n: number): string[] {
  const glyphs = String(Math.max(0, Math.floor(n))).split("").map((d) => DIGITS[d] ?? DIGITS["0"]);
  const rows = ["", "", "", "", "", "", ""].map((_, r) => glyphs.map((g) => g[r].replace(/0/g, ".").replace(/1/g, "w")).join("."));
  // Two stitches per font pixel, so the strokes are thick enough to read from across a room.
  const wide = rows.flatMap((r) => {
    const line = "." + r.split("").map((ch) => ch + ch).join("") + ".";
    return [line, line];
  });
  const pad = ".".repeat(wide[0].length);
  return [pad, ...wide, pad];
}

// ---- the Nutcracker emblem ------------------------------------------------------------------------
// The head and the jaw are separate pieces so the jaw can snap shut on a deny.

export const NUT_MAP = { K: YARN.ink, Y: YARN.gold, S: YARN.skin, W: "#ffffff", B: YARN.ink, R: YARN.berry };
export const NUT_HEAD = [
  "..KKKKKKKKK..", "..KKKKKKKKK..", "..KKKKKKKKK..", "..YYYYYYYYY..", ".SSSSSSSSSSS.", ".SSBSSSSSBSS.", ".SSSSSSSSSSS.", ".SBBBBSBBBBS.", ".SSBBSSSBBSS.", ".WWWWWWWWWWW.",
];
export const NUT_JAW = [".WWWWWWWWWWW.", ".SSSSSSSSSSS.", "..WWWWWWWWW..", "...WWWWWWW..."];
