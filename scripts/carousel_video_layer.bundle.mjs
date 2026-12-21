#!/usr/bin/env node
import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);

// scripts/carousel_video_layer.mjs
import { mkdirSync, readFileSync as readFileSync3, writeFileSync } from "node:fs";
import { join as join3 } from "node:path";

// server/render.ts
import sharp7 from "sharp";

// server/auth.ts
var MAX_AGE_SEC = 24 * 60 * 60;

// server/look.ts
import sharp from "sharp";
var lum = (r2, g, b) => r2 * 0.2126 + g * 0.7152 + b * 0.0722;
var smooth = (x, a, b) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
function percentile(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p / 100 * (sorted.length - 1))))];
}
async function calmZone(img, hint, frac = 0.42) {
  const { data, info } = await sharp(img).resize({ width: 400 }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const n = Math.floor(h * frac);
  const busy2 = (y0, y1) => {
    let s = 0, s2 = 0, gx = 0, gy = 0, cnt = 0, cx = 0, cy = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < w; x++) {
        const v = data[y * w + x] / 255;
        s += v;
        s2 += v * v;
        cnt++;
        if (x > 0) {
          gx += Math.abs(v - data[y * w + x - 1] / 255);
          cx++;
        }
        if (y > y0) {
          gy += Math.abs(v - data[(y - 1) * w + x] / 255);
          cy++;
        }
      }
    }
    const mean = s / cnt;
    return Math.sqrt(Math.max(0, s2 / cnt - mean * mean)) + 4 * (gx / cx + gy / cy);
  };
  const median = (y0, y1) => {
    const a = Float32Array.from(data.subarray(y0 * w, y1 * w)).sort();
    return a[a.length >> 1];
  };
  const zone = hint === "top" || hint === "bottom" ? hint : busy2(0, n) < busy2(h - n, h) * 0.9 ? "top" : "bottom";
  const L = zone === "top" ? median(0, n) : median(h - n, h);
  return { zone, text: L > 165 ? "dark" : "light", source: hint === "top" || hint === "bottom" ? "hint" : "auto" };
}
function softVeil(rgb, w, h, zone, strength = 0.42, frac = 0.36, band, tone = true, adj = {}, rowsOut) {
  const px = w * h;
  const y = new Float32Array(px);
  for (let i = 0; i < px; i++) y[i] = lum(rgb[i * 3] / 255, rgb[i * 3 + 1] / 255, rgb[i * 3 + 2] / 255);
  const sorted = Float32Array.from(y).sort();
  const med = percentile(sorted, 50);
  let g = 1;
  if (tone && (med < 0.32 || med > 0.58)) {
    const target = med < 0.32 ? 0.36 : 0.52;
    g = Math.log(target) / Math.log(Math.min(0.95, Math.max(0.05, med)));
    g = Math.min(1.2, Math.max(0.8, g));
    g = 1 + (g - 1) * 0.6;
  }
  let hot = 0;
  for (let i = 0; i < px; i++) if (y[i] > 0.97) hot++;
  if (hot / px > 0.02) g = Math.max(g, 0.97);
  if (adj.bright) g *= adj.bright === "up" ? 0.8 : 1.25;
  const lift = !tone ? 0 : Math.min(Math.max(percentile(sorted, 0.5) - 0.04, 0), 0.06) * 0.5;
  const toned = (yi) => Math.pow(Math.min(1, Math.max(0, (yi - lift) / (1 - lift))), g);
  let weight = (row) => {
    const t = h > 1 ? row / (h - 1) : 0;
    return smooth(zone.zone === "top" ? 1 - t : t, 1 - frac, 1);
  };
  if (zone && band) {
    const margin = Math.round(h * 0.05);
    const feather = Math.round(h * 0.22);
    const y0 = Math.max(0, band.y0 - margin);
    const y1 = Math.min(h - 1, band.y1 + margin);
    const under = [];
    for (let row = y0; row <= y1; row += 2) for (let col = 0; col < w; col += 2) under.push(toned(y[row * w + col]));
    under.sort((a, b) => a - b);
    const hi = under.length ? under[Math.floor(under.length * 0.85)] : 0;
    if (zone.text === "light") strength = Math.min(0.7, Math.max(strength, 1 - 0.4 / Math.max(hi, 1e-3)));
    else strength = Math.min(0.75, Math.max(strength, hi < 0.6 ? (0.6 - hi) / (0.45 * (1 - hi)) : 0));
    weight = (row) => zone.zone === "top" ? row <= y1 ? 1 : 1 - smooth(row, y1, y1 + feather) : row >= y0 ? 1 : smooth(row, y0 - feather, y0);
    if (adj.free) {
      const toTop = band.y0 < h * 0.25;
      const toBottom = band.y1 > h * 0.75;
      weight = (row) => row < y0 ? toTop ? 1 : smooth(row, y0 - feather, y0) : row > y1 ? toBottom ? 1 : 1 - smooth(row, y1, y1 + feather) : 1;
      if (adj.free.strength !== null) strength = Math.min(0.85, Math.max(0, adj.free.strength));
    }
  }
  if (adj.veil) strength = Math.min(0.9, adj.veil === "more" ? strength * 1.45 : strength * 0.55);
  const out = Buffer.alloc(px * 3);
  for (let row = 0; row < h; row++) {
    const m = zone ? weight(row) * strength : 0;
    if (rowsOut) rowsOut[row] = m;
    for (let col = 0; col < w; col++) {
      const i = row * w + col;
      const yi = y[i];
      const yn = toned(yi);
      const k = yn / Math.max(yi, 1e-4);
      let r2 = rgb[i * 3] / 255 * k;
      let gg = rgb[i * 3 + 1] / 255 * k;
      let b = rgb[i * 3 + 2] / 255 * k;
      const mx = Math.max(r2, gg, b, 1);
      r2 /= mx;
      gg /= mx;
      b /= mx;
      if (m > 0) {
        if (zone.text === "light") {
          r2 *= 1 - m;
          gg *= 1 - m;
          b *= 1 - m;
        } else {
          r2 += (1 - r2) * m * 0.45;
          gg += (1 - gg) * m * 0.45;
          b += (1 - b) * m * 0.45;
        }
      }
      const dz = () => Math.random() - 0.5;
      out[i * 3] = Math.min(255, Math.max(0, Math.round(r2 * 255 + dz())));
      out[i * 3 + 1] = Math.min(255, Math.max(0, Math.round(gg * 255 + dz())));
      out[i * 3 + 2] = Math.min(255, Math.max(0, Math.round(b * 255 + dz())));
    }
  }
  return out;
}

// server/overlay.ts
import satori from "satori";
import sharp2 from "sharp";

// server/typo.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";

// brand/typography.json
var typography_default = {
  _: "\u0404\u0414\u0418\u041D\u0415 \u0414\u0416\u0415\u0420\u0415\u041B\u041E \u0428\u0420\u0418\u0424\u0422\u0406\u0412 TravelLab. \u0417 21.12.2026 \u2014 \u0433\u0430\u0439\u0434 \u0406\u0440\u0438 \xABQuiet Luxury / Full Photo Edition\xBB v1.0 (guide/guide.md): Playfair Display 400 + Playfair Display 700 + Montserrat 400, \u0440\u0456\u0432\u043D\u043E \u0442\u0440\u0438 \u0444\u0430\u0439\u043B\u0438, \u0456\u043D\u0448\u0438\u0445 \u0433\u0430\u0440\u043D\u0456\u0442\u0443\u0440 \u0456 \u0432\u0430\u0433 \u043D\u0435\u043C\u0430\u0454. \u0417\u0430\u043C\u0456\u043D\u044E\u0454 \xABJost \u0441\u043A\u0440\u0456\u0437\u044C\xBB (18.12, \u0430\u0440\u0445\u0456\u0432 \u2014 _archive_jost_2026-12-18/). \u0420\u0435\u0434\u0430\u0433\u0443\u0432\u0430\u0442\u0438 \u0422\u0406\u041B\u042C\u041A\u0418 \u0442\u0443\u0442, \u0434\u0430\u043B\u0456 `node sync.mjs` \u0440\u043E\u0437\u043A\u043B\u0430\u0434\u0430\u0454 \u043A\u043E\u043F\u0456\u0457 \u0432 \u0430\u043F\u043A\u0443.",
  version: "quiet-luxury-1.0",
  faces: {
    playfair: { family: "Playfair Display", weight: 400, file: "PlayfairDisplay_400Regular", name: "Playfair", space: 0.249, asc: 1.082, desc: 0.251, sha256: "861f838d481d28cbbd4793e45dc02f01d04c81e06ed98ab2779ca152ace9f27b" },
    "playfair-bold": { family: "Playfair Display", weight: 700, file: "PlayfairDisplay_700Bold", name: "Playfair Bold", space: 0.233, asc: 1.082, desc: 0.251, sha256: "4f3b87b5aa297eed5e5a48dbd9941356ca0313d4725b02c29a298cb042b7b31b" },
    montserrat: { family: "Montserrat", weight: 400, file: "Montserrat_400Regular", name: "Montserrat", space: 0.262, asc: 0.968, desc: 0.251, sha256: "ef9cf99f0175bef530b88934bd904fcf56f773cec6fd4dfb8ccaf7ce2bbd395e" }
  },
  roles: {
    display: { face: "playfair", track: 0, upper: false, lh: 1.12, note: "HOTEL / EMOTION: \u043D\u0430\u0437\u0432\u0430 \u0433\u043E\u0442\u0435\u043B\u044E, \u0435\u043C\u043E\u0446\u0456\u0439\u043D\u0430 \u0444\u0440\u0430\u0437\u0430 (Playfair 400)" },
    displayBold: { face: "playfair-bold", track: 0, upper: false, lh: 1.1, note: "GUIDE: \u043F\u0440\u0430\u043A\u0442\u0438\u0447\u043D\u0438\u0439 \u0433\u0456\u0434, \u0432\u0430\u0436\u043B\u0438\u0432\u0438\u0439 \u0444\u0430\u043A\u0442 (Playfair 700)" },
    label: { face: "montserrat", track: 0.13, upper: true, lh: 1.25, note: "\u0440\u0443\u0431\u0440\u0438\u043A\u0430 / \u0433\u0435\u043E\u0433\u0440\u0430\u0444\u0456\u044F \u043D\u0430\u0434 \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043A\u043E\u043C: \u043A\u0430\u043F\u0441, \u0440\u043E\u0437\u0440\u044F\u0434\u043A\u0430 \u22485 px \u043D\u0430 38 px" },
    sub: { face: "montserrat", track: 0, upper: false, lh: 1.3, note: "\u043F\u043E\u044F\u0441\u043D\u0435\u043D\u043D\u044F \u043F\u0456\u0434 \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043A\u043E\u043C, \u043F\u0456\u0434\u043F\u0438\u0441, \u0434\u0430\u0442\u0430, \u0446\u0456\u043D\u0430" },
    body: { face: "montserrat", track: 0, upper: false, lh: 1.5, note: "\u043E\u0441\u043D\u043E\u0432\u043D\u0438\u0439 \u0442\u0435\u043A\u0441\u0442" },
    cta: { face: "montserrat", track: 0.13, upper: true, lh: 1.25, note: "\u0437\u0430\u043A\u043B\u0438\u043A / \u043A\u043D\u043E\u043F\u043A\u0430" }
  },
  sizes: {
    _: "\u0447\u0430\u0441\u0442\u043A\u0438 \u0448\u0438\u0440\u0438\u043D\u0438 \u043A\u0430\u0434\u0440\u0443 (\u0433\u0430\u0439\u0434: px \u043D\u0430 \u043F\u043E\u043B\u043E\u0442\u043D\u0456 1080)",
    label: 0.035,
    hotel: 0.092,
    emotion: 0.1,
    guide: 0.115,
    description: 0.039
  },
  colors: { light: "#F3EFE5", dark: "#243B3C", gradient: "#0B1415" },
  legacyFaces: { jost: "playfair", cormorant: "playfair", tenor: "playfair", hand: "playfair" },
  legacyNote: "\u0421\u0442\u0430\u0440\u0456 \u0437\u0431\u0435\u0440\u0435\u0436\u0435\u043D\u0456 \u0441\u043F\u0435\u043A\u0438 \u043C\u0430\u044E\u0442\u044C font: jost | cormorant | tenor | hand \u2014 \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043E\u043A \u043C\u0430\u043B\u044E\u0454\u0442\u044C\u0441\u044F Playfair 400. \u041D\u0430\u0434\u043F\u0438\u0441 \u0437\u0432\u0435\u0440\u0445\u0443 (kicker) \u0437\u0430\u0432\u0436\u0434\u0438 Montserrat 400 \u043A\u0430\u043F\u0441\u043E\u043C, \u0445\u043E\u0447 \u0431\u0438 \u0449\u043E \u0441\u0442\u043E\u044F\u043B\u043E \u0432 \u0441\u043F\u0435\u0446\u0456.",
  forbidden: ["Jost", "Manrope", "Cormorant", "Tenor", "Marck", "Prata", "Buongiorno", "Nunito", "Lora", "Georgia"],
  videoRoles: { hook: "display", title: "display", word: "displayBold", num: "display", sub: "sub", label: "label" },
  videoLh: 1.3
};

// server/typo.ts
var TYPO = typography_default;
var def = (k) => {
  const f = typography_default.faces[k];
  return { name: f.family, weight: f.weight, space: f.space, script: false, asc: f.asc, desc: f.desc };
};
var faceOf = (key) => key in typography_default.faces ? key : typography_default.legacyFaces[key] ?? "playfair";
var FONT = Object.fromEntries(
  [...Object.keys(typography_default.faces), ...Object.keys(typography_default.legacyFaces)].map((k) => [k, def(faceOf(k))])
);
var ROLE = Object.fromEntries(
  Object.keys(typography_default.roles).map((r2) => [r2, { ...def(typography_default.roles[r2].face), track: typography_default.roles[r2].track, upper: typography_default.roles[r2].upper, lh: typography_default.roles[r2].lh }])
);
var fontOf = (font, role) => role === "kicker" ? ROLE.label : FONT[font] ?? FONT.playfair;
var CAP = { font: "hand", scale: 2, drop: 0.42, kern: 0.03 };
var CAP_OK = /* @__PURE__ */ new Set([..."\u0410\u0411\u0412\u0413\u0404\u0416\u0417\u0418\u0406\u0419\u041A\u041B\u041C\u041D\u041E\u041F\u0420\u0421\u0423\u0426\u0427\u0428\u0429\u042FABCDHIJKLMNOPQUWYZ"]);
function capBox(titleFont, size, lh) {
  const t = FONT[titleFont] ?? FONT.playfair;
  const c = FONT[CAP.font];
  const cs = Math.round(size * CAP.scale);
  const mt = Math.round(((lh - t.asc - t.desc) / 2 + t.asc) * size + CAP.drop * size - ((1 - c.asc - c.desc) / 2 + c.asc) * cs);
  return { size: cs, mt, mb: Math.round(size * lh) - mt - cs, mr: Math.round(CAP.kern * size) };
}
var CREAM = typography_default.colors.light;
var GRAPH = typography_default.colors.dark;
var GOLD = "#C9B27C";
var TRACK_UPPER = typography_default.roles.label.track;
var GAP = 16 / 1080;
var fonts = null;
function loadFonts() {
  if (!fonts) {
    const dir2 = join(process.cwd(), "server", "fonts");
    fonts = Object.values(typography_default.faces).map((f) => ({
      name: f.family,
      data: zeroWidth(readFileSync(join(dir2, `${f.file}.ttf`))),
      weight: f.weight,
      style: "normal"
    }));
  }
  return fonts;
}
function zeroWidth(src) {
  const b = Buffer.from(src);
  const tables = {};
  for (let i = 0, n = b.readUInt16BE(4); i < n; i++) tables[b.toString("latin1", 12 + i * 16, 16 + i * 16)] = b.readUInt32BE(20 + i * 16);
  const cmap = tables.cmap;
  let sub = -1;
  for (let i = 0, n = b.readUInt16BE(cmap + 2); i < n; i++) {
    const at = cmap + 4 + i * 8;
    const o = cmap + b.readUInt32BE(at + 4);
    if (b.readUInt16BE(o) === 4 && (b.readUInt16BE(at) === 3 || b.readUInt16BE(at) === 0)) {
      sub = o;
      break;
    }
  }
  if (sub < 0) return b;
  const seg = b.readUInt16BE(sub + 6) / 2;
  const end = sub + 14;
  const start = end + seg * 2 + 2;
  const delta = start + seg * 2;
  const range = delta + seg * 2;
  const glyph = (c) => {
    for (let i = 0; i < seg; i++) {
      if (b.readUInt16BE(end + i * 2) < c) continue;
      const s = b.readUInt16BE(start + i * 2);
      if (s > c) return 0;
      const ro = b.readUInt16BE(range + i * 2);
      const g = ro ? b.readUInt16BE(range + i * 2 + ro + 2 * (c - s)) : c;
      return g ? g + b.readUInt16BE(delta + i * 2) & 65535 : 0;
    }
    return 0;
  };
  const metrics = b.readUInt16BE(tables.hhea + 34);
  for (const c of [8203, 8204, 8205, 8288, 65279]) {
    const g = glyph(c);
    if (g && g < metrics) b.writeUInt16BE(0, tables.hmtx + g * 4);
  }
  return b;
}
var el = (type, style, children) => ({ type, props: { style, children } });
var typo1 = (s) => s.replace(/(\d)\s*([–—-])\s*(\d)/g, "$1$2$3").replace(new RegExp("(^|\\s)(\\p{L}{1,2})\\s+(?=\\S)", "gu"), "$1$2\xA0").replace(new RegExp("(^|\\s)(\\p{L}{1,2})\\s+(?=\\S)", "gu"), "$1$2\xA0");
var typo = (s) => s.split("\n").map(typo1).join("\n");
function blockLines(text) {
  let n = -1;
  return text.split("\n").map((line) => {
    const ws = line.split(/\s+/).filter(Boolean);
    if (!ws.length) return null;
    const groups = [];
    let cur = [];
    ws.forEach((w, i) => {
      cur.push({ text: w, n: ++n });
      if (!(new RegExp("^\\p{L}{1,2}$", "u").test(w) && i < ws.length - 1)) {
        groups.push(cur);
        cur = [];
      }
    });
    if (cur.length) groups.push(cur);
    return groups;
  });
}

// server/overlay.ts
async function textLayer(w, h, t, zone, frame, inset = 0, opts = {}) {
  const color = zone.text === "light" ? CREAM : GRAPH;
  const shadow = zone.text === "light" ? "0 1px 3px rgba(0,0,0,0.45), 0 2px 18px rgba(0,0,0,0.45)" : "none";
  const inner = w - 2 * frame;
  const titleSize = Math.round(inner * (t.small ? 0.05 : t.title.length > 34 ? 0.058 : 0.068) * 1.1 * (opts.size === "bigger" ? 1.2 : opts.size === "smaller" ? 0.85 : 1));
  const side = opts.width === "wide" ? 0.035 : opts.width === "narrow" ? 0.18 : 0.09;
  const kids = [];
  if (t.kicker) {
    kids.push(el("div", {
      fontFamily: ROLE.label.name,
      fontWeight: ROLE.label.weight,
      fontSize: Math.round(inner * 0.026),
      letterSpacing: `${ROLE.label.track}em`,
      textTransform: "uppercase",
      marginBottom: Math.round(inner * 0.022),
      textShadow: shadow
    }, t.kicker));
  }
  kids.push(el("div", { fontFamily: ROLE.display.name, fontWeight: ROLE.display.weight, fontSize: titleSize, lineHeight: 1.18, textShadow: shadow, whiteSpace: "pre-line" }, typo(t.title)));
  const pad = zone.zone === "top" ? { paddingTop: Math.round(frame + inset + (h - 2 * frame) * 0.08) } : { paddingBottom: Math.round(frame + inset + (h - 2 * frame) * 0.07) };
  const root = el("div", {
    width: w,
    height: h,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: zone.zone === "top" ? "flex-start" : "flex-end",
    paddingLeft: Math.round(frame + inner * side),
    paddingRight: Math.round(frame + inner * side),
    ...pad,
    color,
    textAlign: "center"
  }, kids);
  const svg = await satori(root, { width: w, height: h, fonts: loadFonts() });
  return sharp2(Buffer.from(svg)).png().toBuffer();
}
function specBlock(b, unit, gap, color, shadow) {
  const f = fontOf(b.font, b.role);
  const size = Math.max(8, Math.round(b.size * unit));
  const upper = !f.script && b.cap === "upper";
  const track = upper ? TRACK_UPPER * size : 0;
  const sp = f.space * size + track;
  const gold = new Set(b.gold);
  const base2 = { fontFamily: f.name, fontWeight: f.weight, fontSize: size, lineHeight: b.lh, letterSpacing: track, textTransform: upper ? "uppercase" : "none", color, textShadow: shadow };
  const cap = capOf(b);
  const word = (w) => {
    const st = gold.has(w.n) ? { color: GOLD } : {};
    if (!(cap && w.n === 0)) return el("div", st, w.text);
    const c = capBox(b.font, size, b.lh);
    const rest = w.text.trimStart().slice(1);
    const letter = el("div", { fontFamily: FONT[CAP.font].name, fontWeight: FONT[CAP.font].weight, fontSize: c.size, lineHeight: 1, letterSpacing: 0, textTransform: "none", marginTop: c.mt, marginBottom: c.mb, marginRight: rest ? c.mr : 0 }, cap);
    return el("div", { ...st, display: "flex", alignItems: "flex-start" }, rest ? [letter, el("div", {}, rest)] : [letter]);
  };
  const row = cap ? { alignItems: "flex-start" } : {};
  return blockLines(b.text).map((groups) => groups === null ? el("div", { height: gap, width: 1 }) : el(
    "div",
    { ...base2, ...row, display: "flex", flexWrap: "wrap", justifyContent: "center", columnGap: sp, width: "100%" },
    groups.map((g) => g.length === 1 ? word(g[0]) : el("div", { ...row, display: "flex", columnGap: sp }, g.map(word)))
  ));
}
var capOf = (_b) => null;
async function specLayer(w, h, spec, frame, inset = 0) {
  const blocks = spec.blocks.filter((b) => b.text.trim());
  if (!blocks.length) return null;
  const iw = w - 2 * frame;
  const ih = h - 2 * frame - 2 * inset;
  const gap = Math.round(w * GAP);
  const color = spec.color === "dark" ? GRAPH : CREAM;
  const shadow = spec.color === "dark" ? "none" : "0 1px 3px rgba(0,0,0,0.45), 0 2px 18px rgba(0,0,0,0.45)";
  const cx = frame + spec.x * iw;
  const cy = frame + inset + spec.y * ih;
  const kids = [];
  blocks.forEach((b, i) => {
    if (i) kids.push(el("div", { height: gap, width: 1 }));
    kids.push(...specBlock(b, iw, gap, color, shadow));
  });
  const root = el("div", {
    width: w,
    height: h,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    alignItems: "center",
    paddingTop: Math.max(0, 2 * cy - h),
    paddingBottom: Math.max(0, h - 2 * cy),
    paddingLeft: Math.max(0, 2 * cx - w),
    paddingRight: Math.max(0, w - 2 * cx)
  }, [el("div", { display: "flex", flexDirection: "column", alignItems: "center", width: Math.round(spec.w * iw), textAlign: "center" }, kids)]);
  const svg = await satori(root, { width: w, height: h, fonts: loadFonts() });
  return sharp2(Buffer.from(svg)).png().toBuffer();
}
async function swipeHint(w, frame, color) {
  const ink = color === "dark" ? GRAPH : CREAM;
  const shadow = color === "dark" ? "none" : "0 1px 3px rgba(0,0,0,0.45), 0 2px 18px rgba(0,0,0,0.45)";
  const size = Math.max(12, Math.round((w - 2 * frame) * 0.03));
  const aw = Math.round(size * 1.7);
  const ah = Math.round(size * 0.6);
  const sw = Math.max(1.2, size * 0.055);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${aw}" height="${ah}" viewBox="0 0 ${aw} ${ah}"><path d="M${sw} ${ah / 2}H${aw - sw}M${aw - ah * 0.5} ${sw}L${aw - sw} ${ah / 2}L${aw - ah * 0.5} ${ah - sw}" stroke="${ink}" stroke-width="${sw}" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const arrow = { type: "img", props: { width: aw, height: ah, src: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, style: { width: aw, height: ah, marginLeft: Math.round(size * 0.45) } } };
  const f = ROLE.sub;
  const W = Math.round(size * 8);
  const H = Math.round(size * 2);
  const root = el("div", { width: W, height: H, display: "flex", alignItems: "center", justifyContent: "center", color: ink }, [
    el("div", { fontFamily: f.name, fontWeight: f.weight, fontSize: size, lineHeight: 1, color: ink, textShadow: shadow }, "\u0433\u043E\u0440\u0442\u0430\u0439"),
    arrow
  ]);
  const out = await satori(root, { width: W, height: H, fonts: loadFonts() });
  const { data, info } = await sharp2(Buffer.from(out)).png().trim().toBuffer({ resolveWithObject: true });
  return { png: data, w: info.width, h: info.height };
}

// server/presets.ts
var S = TYPO.sizes;
var KICKER = { font: "montserrat", size: S.label, lh: TYPO.roles.label.lh, cap: "upper" };
var CAPTION = { font: "montserrat", size: S.description, lh: TYPO.roles.sub.lh, cap: null };
var PRESETS = {
  hotel: { kicker: KICKER, title: { font: "playfair", size: S.hotel, lh: 1.12, cap: null }, caption: CAPTION },
  thought: { kicker: KICKER, title: { font: "playfair", size: S.emotion, lh: 1.08, cap: null }, caption: CAPTION },
  guide: { kicker: KICKER, title: { font: "playfair-bold", size: S.guide, lh: 1.08, cap: null }, caption: CAPTION },
  minimal: { kicker: null, title: { font: "playfair", size: S.hotel, lh: 1.12, cap: null }, caption: CAPTION }
};

// server/legible.ts
import sharp3 from "sharp";
var LEGIBLE_MIN = Number(process.env.TL_LEGIBLE_MIN) || 4;
var lin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
var LUT = Float32Array.from({ length: 256 }, (_, i) => lin(i));

// server/watermark.ts
import { existsSync, readFileSync as readFileSync2 } from "node:fs";
import { join as join2 } from "node:path";
import satori2 from "satori";
import sharp4 from "sharp";
var GOLD2 = "#C9B27C";
var SIZE = { wm1: 0.34, wm2: 0.26, wm3: 0.27 };
var LIGHT_BG = 150;
var INK_ON_LIGHT = [112, 82, 38];
var INK_ON_DARK = [222, 192, 128];
var BUSY_BG = 60;
var dir = () => join2(process.cwd(), "server", "watermarks");
var fileOf = (k) => join2(dir(), `${k}.png`);
function starSvg(color = GOLD2) {
  const pts = [];
  for (let k = 0; k < 16; k++) {
    const r2 = k % 4 === 0 ? 48 : k % 2 === 0 ? 20 : 6;
    const a = k * 22.5 * Math.PI / 180;
    pts.push(`${(50 + r2 * Math.sin(a)).toFixed(2)},${(50 - r2 * Math.cos(a)).toFixed(2)}`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><polygon points="${pts.join(" ")}" fill="${color}"/></svg>`;
}
var starUrl = () => `data:image/svg+xml;base64,${Buffer.from(starSvg()).toString("base64")}`;
var el2 = (type, style, children, extra = {}) => ({ type, props: { style, children, ...extra } });
var star = (s, style = {}) => el2("img", { width: s, height: s, ...style }, void 0, { src: starUrl(), width: s, height: s });
var caps = (text, size, spacing = "0.18em", style = {}) => el2("div", { fontFamily: ROLE.label.name, fontWeight: ROLE.label.weight, fontSize: size, letterSpacing: spacing, textTransform: "uppercase", ...style }, text);
function stubLayout(k) {
  const W = 600;
  if (k === "wm1") {
    const line = el2("div", { width: 46, height: 2, background: GOLD2 });
    const root2 = el2("div", { width: W * 2, height: 120, display: "flex", alignItems: "center", justifyContent: "center", color: GOLD2 }, [
      caps("Travel Lab", 44, "0.22em"),
      el2("div", { display: "flex", alignItems: "center", margin: "0 22px" }, [line, star(40, { margin: "0 10px" }), line]),
      caps("Private Travel Concierge", 26, "0.2em")
    ]);
    return { root: root2, w: W * 2, h: 120 };
  }
  if (k === "wm2") {
    const D = W;
    const r2 = D * 0.4;
    const fs = 40;
    const text = "TRAVEL LAB \xB7 PRIVATE TRAVEL CONCIERGE \xB7 ";
    const step = 360 / text.length;
    const letters = [...text].map((ch, i) => {
      const a = i * step;
      const rad = a * Math.PI / 180;
      const x = D / 2 + r2 * Math.sin(rad);
      const y = D / 2 - r2 * Math.cos(rad);
      return el2("div", {
        position: "absolute",
        left: x - fs / 2,
        top: y - fs / 2,
        width: fs,
        height: fs,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: ROLE.label.name,
        fontWeight: ROLE.label.weight,
        fontSize: fs,
        transform: `rotate(${a}deg)`
      }, ch === " " ? "\xA0" : ch);
    });
    const ring = (rr) => el2("div", { position: "absolute", left: D / 2 - rr, top: D / 2 - rr, width: rr * 2, height: rr * 2, borderRadius: rr, border: `2px solid ${GOLD2}` });
    const root2 = el2("div", { width: D, height: D, display: "flex", position: "relative", color: GOLD2 }, [
      ring(r2 + fs * 0.75),
      ring(r2 - fs * 0.75),
      ...letters,
      star(D * 0.34, { position: "absolute", left: D * 0.33, top: D * 0.33 })
    ]);
    return { root: root2, w: D, h: D };
  }
  const root = el2("div", { width: W * 1.5, height: 260, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: GOLD2 }, [
    el2("div", { display: "flex", alignItems: "flex-start" }, [
      el2("div", { fontFamily: ROLE.display.name, fontWeight: ROLE.display.weight, fontSize: 114, lineHeight: 1 }, "Travel Lab"),
      star(40, { marginLeft: 10, marginTop: -6 })
    ]),
    caps("Private Travel Concierge", 27, "0.2em", { marginTop: 14 })
  ]);
  return { root, w: W * 1.5, h: 260 };
}
var marks = /* @__PURE__ */ new Map();
async function mark(k) {
  const hit = marks.get(k);
  if (hit) return hit;
  let png;
  if (existsSync(fileOf(k))) png = readFileSync2(fileOf(k));
  else {
    const { root, w, h } = stubLayout(k);
    const svg = await satori2(root, { width: w, height: h, fonts: loadFonts() });
    png = await sharp4(Buffer.from(svg)).png().toBuffer();
  }
  const out = await sharp4(png).ensureAlpha().trim({ threshold: 1 }).png().toBuffer().catch(() => sharp4(png).ensureAlpha().png().toBuffer());
  marks.set(k, out);
  return out;
}
function busy(g, gw, x0, y0, w, h) {
  let s = 0, s2 = 0, e = 0, n = 0;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const v = g[y * gw + x];
      s += v;
      s2 += v * v;
      n++;
      if (x > x0) e += Math.abs(v - g[y * gw + x - 1]);
    }
  }
  if (!n) return 0;
  const m = s / n;
  return Math.sqrt(Math.max(0, s2 / n - m * m)) + 2 * e / n;
}
async function focusX(img, w, h, half) {
  const hh = Math.floor(h / 2);
  const band = await sharp4(img).extract({ left: 0, top: half === "top" ? 0 : h - hh, width: w, height: hh }).resize({ width: 300 }).png().toBuffer({ resolveWithObject: true });
  const win = 120;
  const r2 = await sharp4(band.data).resize(win, band.info.height, { fit: "cover", position: sharp4.strategy.attention }).toBuffer({ resolveWithObject: true });
  const info = r2.info;
  if (info.attentionX) return info.attentionX / 300;
  return (Math.abs(info.cropOffsetLeft ?? 90) + win / 2) / 300;
}
async function addWatermark(img, k, textZone, pad, inset = 0, layerOnly = false) {
  const meta = await sharp4(img).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  const base2 = Math.min(w, h);
  const mw = Math.round(base2 * SIZE[k]);
  const m = await sharp4(await mark(k)).resize({ width: mw }).png().toBuffer({ resolveWithObject: true });
  const mh = m.info.height;
  const gap = pad + Math.round(base2 * 0.035);
  const ys = textZone === "bottom" ? [gap + inset] : [h - gap - inset - mh];
  const xs = [w - gap - mw, gap];
  const S2 = 4;
  const gw = Math.max(1, Math.round(w / S2));
  const gh = Math.max(1, Math.round(h / S2));
  const grey = await sharp4(img).resize(gw, gh, { fit: "fill" }).greyscale().raw().toBuffer();
  let best = { x: xs[1], y: ys[0], score: Infinity };
  for (const y of ys) {
    for (const x of xs) {
      const score = busy(grey, gw, Math.floor(x / S2), Math.floor(y / S2), Math.max(1, Math.floor(mw / S2)), Math.max(1, Math.floor(mh / S2))) * (x === xs[1] ? 1.08 : 1);
      if (score < best.score) best = { x, y, score };
    }
  }
  const focus = await focusX(img, w, h, ys[0] < h / 2 ? "top" : "bottom").catch(() => null);
  if (focus !== null) {
    const dist = xs.map((x) => Math.abs((x + mw / 2) / w - focus));
    if (Math.min(...dist) < 0.3) best.x = dist[0] > dist[1] ? xs[0] : xs[1];
  }
  const gx = Math.floor(best.x / S2), gy = Math.floor(best.y / S2), gmw = Math.max(1, Math.floor(mw / S2)), gmh = Math.max(1, Math.floor(mh / S2));
  let lum2 = 0;
  for (let y = gy; y < Math.min(gh, gy + gmh); y++) for (let x = gx; x < Math.min(gw, gx + gmw); x++) lum2 += grey[y * gw + x];
  lum2 /= gmw * gmh;
  const light = lum2 > LIGHT_BG;
  const noisy = busy(grey, gw, gx, gy, gmw, gmh) > BUSY_BG;
  const alpha = await sharp4(m.data).extractChannel(3).raw().toBuffer();
  const ink = light ? INK_ON_LIGHT : INK_ON_DARK;
  const tinted = Buffer.alloc(mw * mh * 4);
  for (let i = 0; i < mw * mh; i++) {
    tinted[i * 4] = ink[0];
    tinted[i * 4 + 1] = ink[1];
    tinted[i * 4 + 2] = ink[2];
    tinted[i * 4 + 3] = Math.min(255, Math.round(alpha[i] * 1.15));
  }
  const markPng = await sharp4(tinted, { raw: { width: mw, height: mh, channels: 4 } }).png().toBuffer();
  const layers = [];
  if (noisy) {
    const vp = Math.round(Math.max(mw, mh) * 0.3);
    const vw = mw + vp * 2, vh = mh + vp * 2;
    const v = light ? 255 : 0;
    const veil = await sharp4({ create: { width: vw, height: vh, channels: 4, background: { r: v, g: v, b: v, alpha: 0 } } }).composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}"><ellipse cx="${vw / 2}" cy="${vh / 2}" rx="${mw / 2 + vp * 0.25}" ry="${mh / 2 + vp * 0.25}" fill="rgb(${v},${v},${v})" fill-opacity="${light ? 0.4 : 0.3}"/></svg>`) }]).blur(Math.max(1, vp * 0.6)).png().toBuffer();
    layers.push({ input: veil, left: Math.max(0, best.x - vp), top: Math.max(0, best.y - vp) });
  }
  if (!light) {
    const blur = Math.max(1, Math.round(mw * 0.012));
    const e = blur * 3;
    const rgba = Buffer.alloc(mw * mh * 4);
    for (let i = 0; i < mw * mh; i++) rgba[i * 4 + 3] = Math.round(alpha[i] * 0.7);
    const shadow = await sharp4(rgba, { raw: { width: mw, height: mh, channels: 4 } }).extend({ top: e, bottom: e, left: e, right: e, background: { r: 0, g: 0, b: 0, alpha: 0 } }).blur(blur).png().toBuffer();
    layers.push({ input: shadow, left: Math.max(0, best.x - e), top: Math.max(0, best.y - e + 1) });
  }
  layers.push({ input: markPng, left: best.x, top: best.y });
  const canvas = layerOnly ? sharp4({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }) : sharp4(img);
  return canvas.composite(layers).png().toBuffer();
}

// server/collection.ts
import satori3 from "satori";
import sharp6 from "sharp";

// server/phash.ts
import sharp5 from "sharp";

// server/collection.ts
var FRAME = 30 / 1080;

// server/render.ts
var FRAME2 = 30 / 1080;
var FEED = { w: 1080, h: 1350 };
var TG_LONG = 1600;
var TG_VIDEO_LONG = 1280;
var STORY = { w: 1080, h: 1920 };
var STORY_SAFE = 0.09;
var CROP = { centre: sharp7.gravity.centre, north: sharp7.gravity.north, south: sharp7.gravity.south };
async function base(src, platform, edit = {}, video = false) {
  const { data, info } = await sharp7(src).rotate().toBuffer({ resolveWithObject: true });
  let w = FEED.w;
  let h = FEED.h;
  if (platform === "telegram") {
    const scale = Math.min(1, (video ? TG_VIDEO_LONG : TG_LONG) / Math.max(info.width, info.height));
    w = Math.round(info.width * scale);
    h = Math.round(info.height * scale);
    if (video) {
      w -= w % 2;
      h -= h % 2;
    }
  }
  if (platform === "story") {
    w = STORY.w;
    h = STORY.h;
  }
  const inset = platform === "story" ? Math.round(h * STORY_SAFE) : 0;
  const pad = Math.round((platform === "telegram" ? Math.max(w, h) : w) * FRAME2);
  const iw = w - 2 * pad;
  const ih = h - 2 * pad;
  const position = edit.crop ? CROP[edit.crop] : sharp7.strategy.attention;
  const crop = await sharp7(data).resize(iw, ih, { fit: "cover", position }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  return { w, h, pad, inset, iw, ih, crop };
}
async function videoSlideLayers(poster, platform, params = {}) {
  const edit = { ...params.edit ?? {}, crop: params.edit?.crop ?? "centre" };
  const b = await base(poster, platform, edit, true);
  const { w, h, pad, inset, iw, ih, crop } = b;
  let text = params.text ?? null;
  let spec = params.spec ?? null;
  let hint = text?.zone_hint ?? null;
  if (edit.text === "off") {
    text = null;
    spec = null;
  }
  if (edit.text === "top" || edit.text === "bottom") hint = edit.text;
  let zone;
  let layer;
  let band = null;
  let adj;
  if (spec) {
    layer = await specLayer(w, h, spec, pad, inset);
    if (params.swipe) layer = await withSwipe(layer, w, h, pad, inset, spec.color);
    zone = layer ? { zone: spec.y < 0.5 ? "top" : "bottom", text: spec.color, source: "hint" } : null;
    band = layer ? await textBand(layer, w, h, pad) : null;
    adj = { bright: edit.bright, free: { strength: spec.veil } };
  } else if (params.look && text?.title) {
    const a = await agentSpec(b, text, hint, edit, params.look);
    layer = params.swipe ? await withSwipe(a.layer, w, h, pad, inset, a.zone.text) : a.layer;
    zone = a.zone;
    band = layer ? await textBand(layer, w, h, pad) : null;
    adj = { veil: edit.veil, bright: edit.bright };
  } else {
    zone = text?.title ? await calmZone(await sharp7(crop, { raw: { width: iw, height: ih, channels: 3 } }).png().toBuffer(), hint) : null;
    layer = zone && text ? await textLayer(w, h, text, zone, pad, inset, { size: edit.size, width: edit.width }) : null;
    if (params.swipe && zone) layer = await withSwipe(layer, w, h, pad, inset, zone.text);
    band = layer ? await textBand(layer, w, h, pad) : null;
    adj = { veil: edit.veil, bright: edit.bright };
  }
  const rowsM = new Float32Array(ih);
  const toned = softVeil(crop, iw, ih, zone, void 0, void 0, band, false, adj, rowsM);
  const dark = zone?.text === "dark";
  const v = Buffer.alloc(w * h * 4);
  for (let row = 0; row < ih; row++) {
    const a = Math.round(Math.min(1, rowsM[row] * (dark ? 0.45 : 1)) * 255);
    if (!a) continue;
    for (let col = 0; col < iw; col++) {
      const o = ((row + pad) * w + pad + col) * 4;
      if (dark) {
        v[o] = 255;
        v[o + 1] = 255;
        v[o + 2] = 255;
      }
      v[o + 3] = a;
    }
  }
  const veil = await sharp7(v, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
  let img = sharp7(toned, { raw: { width: iw, height: ih, channels: 3 } }).extend({ top: pad, bottom: pad, left: pad, right: pad, background: "#ffffff" });
  if (layer) img = sharp7(await img.png().toBuffer()).composite([{ input: layer }]);
  const shot = await img.png().toBuffer();
  const wmLayer = params.wm ? await addWatermark(shot, params.wm, zone?.zone ?? null, pad, inset, true) : null;
  const f = Buffer.alloc(w * h * 4, 255);
  for (let row = pad; row < pad + ih; row++) f.fill(0, (row * w + pad) * 4, (row * w + pad + iw) * 4);
  const overlays = [];
  if (layer) overlays.push({ input: layer });
  if (wmLayer) overlays.push({ input: wmLayer });
  const frameImg = sharp7(f, { raw: { width: w, height: h, channels: 4 } });
  const frame = await (overlays.length ? sharp7(await frameImg.png().toBuffer()).composite(overlays) : frameImg).png().toBuffer();
  const preview = await sharp7(shot).composite(wmLayer ? [{ input: wmLayer }] : []).jpeg({ quality: 92 }).toBuffer();
  return { frame, veil, geo: { w, h, pad, iw, ih, crop: edit.crop }, preview };
}
async function withSwipe(layer, w, h, pad, inset, color) {
  if (!layer) return layer;
  const r2 = await rows(layer, w, h);
  if (!r2) return layer;
  const hint = await swipeHint(w, pad, color);
  const gap = Math.round(w * GAP);
  let top = r2.y1 + gap;
  if (top + hint.h > h - pad - inset - Math.round(h * 0.03)) top = r2.y0 - gap - hint.h;
  top = Math.max(pad + inset, top);
  return sharp7(layer).composite([{ input: hint.png, left: Math.round((w - hint.w) / 2), top }]).png().toBuffer();
}
async function textBand(layer, w, h, pad) {
  const r2 = await rows(layer, w, h);
  return r2 && { y0: Math.max(0, r2.y0 - pad), y1: Math.min(h - 2 * pad - 1, r2.y1 - pad) };
}
async function rows(layer, w, h) {
  const a = await sharp7(layer).ensureAlpha().extractChannel(3).raw().toBuffer();
  let y0 = -1;
  let y1 = -1;
  for (let row = 0; row < h; row++) {
    let on = false;
    for (let col = 0; col < w; col += 2) if (a[row * w + col] > 40) {
      on = true;
      break;
    }
    if (on) {
      if (y0 < 0) y0 = row;
      y1 = row;
    }
  }
  return y0 < 0 ? null : { y0, y1 };
}
var CLEAN_FROM = process.env.TL_CLEAN_FROM || "2026-12-20T21:00:00Z";
async function agentSpec(b, t, hint, edit, look) {
  const zone = await calmZone(await sharp7(b.crop, { raw: { width: b.iw, height: b.ih, channels: 3 } }).png().toBuffer(), edit.text === "top" || edit.text === "bottom" ? edit.text : hint);
  const mul = edit.size === "bigger" ? 1.2 : edit.size === "smaller" ? 0.85 : 1;
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  const L = t.small ? look.caption : look.title;
  const blocks = [];
  if (!t.small && look.kicker && t.kicker) blocks.push({ role: "kicker", text: t.kicker, font: look.kicker.font, size: look.kicker.size, lh: look.kicker.lh, gold: [], cap: look.kicker.cap === "upper" ? "upper" : null });
  blocks.push({
    role: "title",
    text: t.title,
    font: L.font,
    size: r4(L.size * (!t.small && t.title.length > 34 ? 0.853 : 1) * mul),
    lh: L.lh,
    gold: [],
    cap: L.cap === "upper" ? "upper" : L.cap === "hand" && !t.small ? "hand" : null
  });
  const side = edit.width === "wide" ? 0.035 : edit.width === "narrow" ? 0.18 : 0.09;
  const spec = { v: 1, x: 0.5, y: zone.zone === "top" ? 0.2 : 0.8, w: r4(1 - 2 * side), veil: null, color: zone.text, blocks, source: "ai" };
  const ih = b.h - 2 * b.pad - 2 * b.inset;
  let layer = await specLayer(b.w, b.h, spec, b.pad, b.inset);
  const r2 = layer ? await rows(layer, b.w, b.h) : null;
  if (layer && r2) {
    const target = zone.zone === "top" ? b.pad + b.inset + (b.h - 2 * b.pad) * 0.08 - r2.y0 : b.h - b.pad - b.inset - (b.h - 2 * b.pad) * 0.07 - r2.y1;
    spec.y = Math.min(0.97, Math.max(0.03, r4(spec.y + target / ih)));
    layer = await specLayer(b.w, b.h, spec, b.pad, b.inset);
  }
  return { spec, layer, zone };
}

// scripts/carousel_video_layer.mjs
var [jobPath, outDir] = process.argv.slice(2);
if (!jobPath || !outDir) {
  console.error("usage: node scripts/carousel_video_layer.mjs <job.json> <out_dir>");
  process.exit(2);
}
var job = JSON.parse(readFileSync3(jobPath, "utf8"));
mkdirSync(outDir, { recursive: true });
var r = await videoSlideLayers(readFileSync3(job.poster), job.platform === "telegram" ? "telegram" : "instagram", job.params ?? {});
writeFileSync(join3(outDir, "frame.png"), r.frame);
writeFileSync(join3(outDir, "veil.png"), r.veil);
writeFileSync(join3(outDir, "preview.jpg"), r.preview);
writeFileSync(join3(outDir, "geo.json"), JSON.stringify(r.geo));
console.log(`\u0448\u0430\u0440\u0438: ${r.geo.w}\xD7${r.geo.h}, \u0432\u0456\u043A\u043D\u043E ${r.geo.iw}\xD7${r.geo.ih}, \u0440\u0430\u043C\u043A\u0430 ${r.geo.pad}px \u2192 ${outDir}`);
