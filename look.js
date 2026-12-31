'use strict';

// Applies the edit settings to a canvas. Everything scales with the photo, so
// a small preview and the full-size export come out looking the same.

const MIX_COLORS = [ // name and hue centre
  ['red', 0], ['orange', 30], ['yellow', 60], ['green', 120],
  ['aqua', 180], ['blue', 225], ['purple', 270], ['magenta', 315],
];
const GRAIN_SIZE = 1200; // longest side at which one grain is one pixel

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

// fullSize: the longest side of the full photo, when the canvas is a smaller copy.
async function applyLook(canvas, s, fullSize = Math.max(canvas.width, canvas.height)) {
  await applyPixels(canvas, s);
  if (s.glow) applyGlow(canvas, s.glow / 100);
  if (s.vignette) applyVignette(canvas, s.vignette / 100);
  if (s.grain) applyGrain(canvas, s.grain / 100, fullSize);
}

/* ---------- Light, curve, colour, mixer and grading ---------- */

// Smooth curve through the points that never overshoots (monotone cubic).
// Takes and returns values from 0 to 255.
function curveFunction(points) {
  const n = points.length;
  const slope = [];
  for (let i = 0; i < n - 1; i++) {
    slope.push((points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0]));
  }
  const tangent = points.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === n - 1) return slope[n - 2];
    const a = slope[i - 1];
    const b = slope[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return (x) => {
    if (x <= points[0][0]) return points[0][1];
    if (x >= points[n - 1][0]) return points[n - 1][1];
    let i = 0;
    while (x > points[i + 1][0]) i++;
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const w = x1 - x0;
    const t = (x - x0) / w;
    const u = 1 - t;
    return y0 * u * u * (1 + 2 * t) + tangent[i] * w * t * u * u
      + y1 * t * t * (3 - 2 * t) - tangent[i + 1] * w * t * t * u;
  };
}

// Brightness 0-1 in, brightness 0-1 out, for the whole Light section and curve.
function toneFunction(s) {
  const gain = 2 ** s.exposure;
  const contrast = s.contrast / 100;
  const highlights = s.highlights / 100;
  const shadows = s.shadows / 100;
  const whites = s.whites / 100;
  const blacks = s.blacks / 100;
  const curve = curveFunction(s.curve);
  return (input) => {
    let v = clamp01(input);
    if (gain !== 1) {
      let x = v ** 2.2; // roughly linear light
      // Brightening rolls off towards white instead of clipping.
      x = gain > 1 ? (x * gain) / Math.sqrt(1 + (gain * gain - 1) * x * x) : x * gain;
      v = x ** (1 / 2.2);
    }
    v -= contrast * 0.12 * Math.sin(2 * Math.PI * v);
    v += highlights * (highlights > 0 ? 0.14 : 0.25) * 6.75 * v * v * (1 - v);
    v += shadows * (shadows > 0 ? 0.25 : 0.14) * 6.75 * v * (1 - v) * (1 - v);
    v = clamp01(v + whites * 0.2 * v ** 3);
    v = clamp01(v + blacks * 0.2 * (1 - v) ** 3);
    return clamp01(curve(v * 255) / 255);
  };
}

function hueOf(r, g, b, max, chroma) {
  let h;
  if (max === r) h = (g - b) / chroma;
  else if (max === g) h = 2 + (b - r) / chroma;
  else h = 4 + (r - g) / chroma;
  return (h * 60 + 360) % 360;
}

// One channel of a fully saturated hue. offset: red 0, green 240, blue 120.
function hueChannel(hue, offset) {
  const h = (((hue + offset) % 360) + 360) % 360;
  return clamp01(Math.abs(h / 60 - 3) - 1);
}

// Returns a function that changes one colour, writing the result to out.
function colourFunction(s) {
  const tone = toneFunction(s);
  const temp = s.temp / 100;
  const tint = s.tint / 100;
  const gainR = 1 + temp * 0.2 + tint * 0.08;
  const gainG = 1 - tint * 0.16;
  const gainB = 1 - temp * 0.25 + tint * 0.08;
  const saturation = 1 + s.saturation / 100;
  const vibrance = s.vibrance / 100;

  const mix = MIX_COLORS.map(([name, centre]) => ({
    centre,
    h: (s[`mix_${name}_h`] / 100) * 30,
    s: s[`mix_${name}_s`] / 100,
    l: s[`mix_${name}_l`] / 100,
  }));
  const mixing = mix.some((m) => m.h || m.s || m.l);

  const grades = ['shadows', 'midtones', 'highlights'].map((name) => {
    const hue = s[`grade_${name}_h`];
    const amount = (s[`grade_${name}_s`] / 100) * 0.5;
    const r = hueChannel(hue, 0);
    const g = hueChannel(hue, 240);
    const b = hueChannel(hue, 120);
    const l = luma(r, g, b);
    const lift = (s[`grade_${name}_l`] / 100) * 0.25;
    return [(r - l) * amount + lift, (g - l) * amount + lift, (b - l) * amount + lift];
  });

  return (r, g, b, out) => {
    r = tone(r * gainR);
    g = tone(g * gainG);
    b = tone(b * gainB);

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    if (chroma > 1e-6) {
      // Vibrance: muted colours change more than vivid ones.
      let boost = saturation * (1 + vibrance * (min / max));
      let lift = 0;
      if (mixing) {
        // Blend between the two nearest colours in the mixer.
        const hue = hueOf(r, g, b, max, chroma);
        let i = mix.length - 1;
        while (mix[i].centre > hue) i--;
        const a = mix[i];
        const c = mix[(i + 1) % mix.length];
        const t = (hue - a.centre) / ((c.centre || 360) - a.centre);
        const newHue = hue + a.h * (1 - t) + c.h * t;
        r = min + chroma * hueChannel(newHue, 0);
        g = min + chroma * hueChannel(newHue, 240);
        b = min + chroma * hueChannel(newHue, 120);
        boost *= 1 + a.s * (1 - t) + c.s * t;
        lift = (a.l * (1 - t) + c.l * t) * chroma * 0.5; // greys stay put
      }
      const l = luma(r, g, b);
      r = clamp01(l + (r - l) * boost + lift);
      g = clamp01(l + (g - l) * boost + lift);
      b = clamp01(l + (b - l) * boost + lift);
    }

    const l = luma(r, g, b);
    const dark = (1 - l) * (1 - l);
    const middle = 4 * l * (1 - l);
    const light = l * l;
    out[0] = clamp01(r + grades[0][0] * dark + grades[1][0] * middle + grades[2][0] * light);
    out[1] = clamp01(g + grades[0][1] * dark + grades[1][1] * middle + grades[2][1] * light);
    out[2] = clamp01(b + grades[0][2] * dark + grades[1][2] * middle + grades[2][2] * light);
  };
}

// Works out the result for a grid of colours once; each pixel then blends
// between grid entries, which is far quicker than redoing all the maths.
const TABLE_SIZE = 41;
let lastTable = {};
function buildColourTable(s) {
  const key = JSON.stringify(s);
  if (lastTable.key === key) return lastTable.table; // same look, next photo
  const n = TABLE_SIZE;
  const table = new Float32Array(n * n * n * 3);
  const colour = colourFunction(s);
  const out = [0, 0, 0];
  let i = 0;
  for (let r = 0; r < n; r++) {
    for (let g = 0; g < n; g++) {
      for (let b = 0; b < n; b++) {
        colour(r / (n - 1), g / (n - 1), b / (n - 1), out);
        table[i++] = out[0] * 255;
        table[i++] = out[1] * 255;
        table[i++] = out[2] * 255;
      }
    }
  }
  lastTable = { key, table };
  return table;
}

/* ---------- Pixel pass, including texture, clarity and dehaze ---------- */

// A small blurred copy: two numbers per pixel, brightness and haze (the
// darkest channel), both 0-255.
function blurredMap(canvas, size, radius) {
  const scale = Math.min(1, size / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const small = toCanvas(canvas, w, h);
  const d = small.getContext('2d').getImageData(0, 0, w, h).data;
  freeCanvas(small);
  const data = new Float32Array(w * h * 2);
  for (let i = 0, j = 0; i < d.length; i += 4, j += 2) {
    data[j] = luma(d[i], d[i + 1], d[i + 2]);
    data[j + 1] = Math.min(d[i], d[i + 1], d[i + 2]);
  }
  blur(data, w, h, 2, 2, radius);
  return { data, w, h };
}

// Reads one full-width row out of a map, smoothly enlarged.
function readMapRow(map, y, width, height, channel, row) {
  const { data, w, h } = map;
  const fy = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / height - 0.5));
  const y0 = Math.floor(fy);
  const y1 = Math.min(h - 1, y0 + 1);
  const ty = fy - y0;
  for (let x = 0; x < width; x++) {
    const fx = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / width - 0.5));
    const x0 = Math.floor(fx);
    const x1 = Math.min(w - 1, x0 + 1);
    const tx = fx - x0;
    const top = data[(y0 * w + x0) * 2 + channel] * (1 - tx) + data[(y0 * w + x1) * 2 + channel] * tx;
    const bottom = data[(y1 * w + x0) * 2 + channel] * (1 - tx) + data[(y1 * w + x1) * 2 + channel] * tx;
    row[x] = top * (1 - ty) + bottom * ty;
  }
}

// Works in strips so a full-size photo never needs a second full-size copy.
async function applyPixels(canvas, s) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  const table = buildColourTable(s);
  const n = TABLE_SIZE;
  const toGrid = (n - 1) / 255;
  const stepR = n * n * 3;
  const stepG = n * 3;

  const texture = s.texture > 0 ? s.texture / 67 : s.texture / 100;
  const clarity = s.clarity > 0 ? s.clarity / 120 : s.clarity / 160;
  const dehaze = s.dehaze / 100;
  const fine = texture ? blurredMap(canvas, 600, 1) : null;
  const broad = clarity || dehaze ? blurredMap(canvas, 320, 6) : null;
  const fineRow = new Float32Array(width);
  const broadRow = new Float32Array(width);
  const hazeRow = new Float32Array(width);
  const air = 242; // assumed colour of haze

  const strip = 256;
  for (let top = 0; top < height; top += strip) {
    const image = ctx.getImageData(0, top, width, Math.min(strip, height - top));
    const d = image.data;
    for (let y = 0, i = 0; y < image.height; y++) {
      if (texture) readMapRow(fine, top + y, width, height, 0, fineRow);
      if (clarity) readMapRow(broad, top + y, width, height, 0, broadRow);
      if (dehaze) readMapRow(broad, top + y, width, height, 1, hazeRow);
      for (let x = 0; x < width; x++, i += 4) {
        let r = d[i];
        let g = d[i + 1];
        let b = d[i + 2];

        if (texture || clarity) {
          const l = luma(r, g, b);
          let detail = 0;
          if (texture) detail += (l - fineRow[x]) * texture;
          if (clarity) detail += (l - broadRow[x]) * clarity * (4 * l * (255 - l)) / 65025; // mostly midtones
          r += detail;
          g += detail;
          b += detail;
        }
        if (dehaze > 0) {
          const clear = 1 - dehaze * 0.7 * (hazeRow[x] / 255);
          r = (r - air) / clear + air;
          g = (g - air) / clear + air;
          b = (b - air) / clear + air;
        } else if (dehaze < 0) {
          r += (r - air) * dehaze * 0.5;
          g += (g - air) * dehaze * 0.5;
          b += (b - air) * dehaze * 0.5;
        }

        // Look the colour up, blending between the eight nearest entries.
        r = r < 0 ? 0 : r > 255 ? n - 1 : r * toGrid;
        g = g < 0 ? 0 : g > 255 ? n - 1 : g * toGrid;
        b = b < 0 ? 0 : b > 255 ? n - 1 : b * toGrid;
        const r0 = Math.min(n - 2, r | 0);
        const g0 = Math.min(n - 2, g | 0);
        const b0 = Math.min(n - 2, b | 0);
        const tr = r - r0;
        const tg = g - g0;
        const tb = b - b0;
        const ub = 1 - tb;
        const w00 = (1 - tr) * (1 - tg);
        const w01 = (1 - tr) * tg;
        const w10 = tr * (1 - tg);
        const w11 = tr * tg;
        const at = r0 * stepR + g0 * stepG + b0 * 3;
        for (let c = 0; c < 3; c++) {
          const p00 = at + c;
          const p01 = p00 + stepG;
          const p10 = p00 + stepR;
          const p11 = p10 + stepG;
          d[i + c] = w00 * (table[p00] * ub + table[p00 + 3] * tb)
            + w01 * (table[p01] * ub + table[p01 + 3] * tb)
            + w10 * (table[p10] * ub + table[p10 + 3] * tb)
            + w11 * (table[p11] * ub + table[p11 + 3] * tb);
        }
      }
    }
    ctx.putImageData(image, 0, top);
    await pause(); // keep the page responsive
  }
}

/* ---------- Glow, vignette and grain ---------- */

// A blurred copy, screened over the photo. The blur is done on a small copy,
// which is quick and gives the same glow at preview and full size.
function applyGlow(canvas, amount) {
  const scale = Math.min(1, 320 / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const small = toCanvas(canvas, w, h);
  const sctx = small.getContext('2d');
  const image = sctx.getImageData(0, 0, w, h);
  blur(image.data, w, h, 4, 3, Math.max(1, Math.round(Math.max(w, h) * 0.02)));
  sctx.putImageData(image, 0, 0);

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha = amount * 0.6;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
  ctx.restore();
  freeCanvas(small);
}

// Three box blurs in each direction look like a smooth Gaussian blur.
// stride: numbers per pixel. channels: how many of those to blur.
function blur(data, w, h, stride, channels, radius) {
  for (let pass = 0; pass < 3; pass++) {
    boxBlur(data, w, h, stride, w * stride, channels, radius); // rows
    boxBlur(data, h, w, w * stride, stride, channels, radius); // columns
  }
}

function boxBlur(data, length, lines, step, lineStep, channels, radius) {
  const source = new Float32Array(length);
  const at = (i) => source[Math.min(length - 1, Math.max(0, i))];
  for (let line = 0; line < lines; line++) {
    for (let channel = 0; channel < channels; channel++) {
      const start = line * lineStep + channel;
      for (let i = 0; i < length; i++) source[i] = data[start + i * step];
      let sum = 0;
      for (let i = -radius; i <= radius; i++) sum += at(i);
      for (let i = 0; i < length; i++) {
        data[start + i * step] = sum / (radius * 2 + 1);
        sum += at(i + radius + 1) - at(i - radius);
      }
    }
  }
}

// Negative darkens the corners, positive lightens them.
function applyVignette(canvas, amount) {
  const ctx = canvas.getContext('2d');
  const colour = amount < 0 ? '0,0,0' : '255,255,255';
  const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.SQRT2);
  for (let i = 0; i <= 16; i++) {
    const t = Math.max(0, (i / 16 - 0.3) / 0.7);
    gradient.addColorStop(i / 16, `rgba(${colour},${Math.abs(amount) * 0.85 * t * t * (3 - 2 * t)})`);
  }
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(canvas.width / 2, canvas.height / 2);
  ctx.fillStyle = gradient;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

let grainTile;
function applyGrain(canvas, amount, fullSize) {
  if (!grainTile) {
    grainTile = document.createElement('canvas');
    grainTile.width = grainTile.height = 512;
    const tctx = grainTile.getContext('2d');
    const image = tctx.createImageData(512, 512);
    for (let i = 0; i < image.data.length; i += 4) {
      const v = 128 + (Math.random() + Math.random() + Math.random() - 1.5) * 170;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = v;
      image.data[i + 3] = 255;
    }
    tctx.putImageData(image, 0, 0);
  }
  // Scale the grain with the photo so the download matches the preview.
  const scale = Math.max(1, fullSize / GRAIN_SIZE) * (Math.max(canvas.width, canvas.height) / fullSize);
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = amount * 0.25;
  ctx.scale(scale, scale);
  ctx.fillStyle = ctx.createPattern(grainTile, 'repeat');
  ctx.fillRect(0, 0, canvas.width / scale, canvas.height / scale);
  ctx.restore();
}
