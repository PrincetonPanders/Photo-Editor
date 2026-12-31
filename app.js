'use strict';

// name, label, minimum, maximum, dreamcore preset. Zero always means "no change".
const CONTROLS = [
  ['brightness', 'Brightness', -100, 100, 25],
  ['contrast', 'Contrast', -100, 100, -30],
  ['shadows', 'Lift shadows', 0, 100, 40],
  ['tint', 'Pink tint', 0, 100, 45],
  ['vibrance', 'Vibrance', 0, 100, 40],
  ['glow', 'Soft glow', 0, 100, 45],
  ['grain', 'Grain', 0, 100, 25],
];
const PREVIEW_SIZE = 1200; // longest side, in pixels
const JPEG_QUALITY = 0.95;
const HEIC_TIMEOUT = 60000; // give up on a stuck HEIC photo after a minute

const $ = (id) => document.getElementById(id);
const settings = {};
const photos = [];
let skipped = []; // names of unreadable files in the latest batch
let settingsVersion = 0;

/* ---------- One-at-a-time queue ---------- */

let queue = Promise.resolve();
let pending = 0;

function enqueue(job) {
  pending++;
  showStatus();
  queue = queue.then(job).catch(console.error).then(() => {
    pending--;
    showStatus();
  });
}

function showStatus() {
  $('status').textContent = pending ? 'Working…' : '';
  $('hint').hidden = !photos.some((photo) => photo.editedUrl);
  $('skipped').hidden = !skipped.length;
  $('skipped').textContent = skipped.length
    ? `Skipped ${skipped.length} ${skipped.length === 1 ? 'file' : 'files'} that couldn't be read: ${skipped.join(', ')}`
    : '';
}

const pause = () => new Promise((resolve) => setTimeout(resolve));

/* ---------- Image helpers ---------- */

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("This browser can't open this file"));
    img.src = url;
  });
}

// Opens a photo file: with the browser if it can, otherwise as HEIC.
// Call close() when done to free the memory.
async function openPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      close() { img.src = ''; URL.revokeObjectURL(url); },
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    if (!(await looksLikeHeic(file))) throw error;
    const bitmap = await convertHeic(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
}

// Checks the contents, because HEIC photos are sometimes misnamed .jpg.
async function looksLikeHeic(file) {
  const start = String.fromCharCode(...new Uint8Array(await file.slice(4, 12).arrayBuffer()));
  return /^ftyp(hei|hev|mif1|msf1)/.test(start);
}

async function convertHeic(file) {
  const buffer = await file.arrayBuffer();
  if (location.protocol === 'file:') {
    await loadScript('vendor/libheif/libheif-bundle.js');
    await loadScript('heic.js');
    return decodeHeic(buffer);
  }
  // A new worker each time: closing it hands all its memory back.
  const worker = new Worker('heic.js');
  let timeout;
  try {
    return await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('HEIC photo took too long')), HEIC_TIMEOUT);
      worker.onmessage = ({ data }) => (data.bitmap ? resolve(data.bitmap) : reject(new Error(data.error)));
      worker.onerror = () => reject(new Error('HEIC converter failed'));
      worker.postMessage(buffer, [buffer]);
    });
  } finally {
    clearTimeout(timeout);
    worker.terminate();
  }
}

const scripts = {};
function loadScript(src) {
  scripts[src] ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Could not load ${src}`));
    script.src = src;
    document.head.append(script);
  });
  return scripts[src];
}

// Draws at the given size. The browser applies the photo's EXIF rotation.
function toCanvas(img, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Photo is too large for this device');
  ctx.fillStyle = '#fff'; // JPEG has no transparency
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  // Over a phone's canvas limit, drawing silently does nothing.
  if (ctx.getImageData(width - 1, height - 1, 1, 1).data[3] !== 255) {
    freeCanvas(canvas);
    throw new Error('Photo is too large for this device');
  }
  return canvas;
}

function toJpeg(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Not enough memory for this photo'))),
      'image/jpeg', JPEG_QUALITY);
  });
}

// Safari holds on to canvas memory unless the size is reset.
function freeCanvas(canvas) {
  canvas.width = canvas.height = 0;
}

/* ---------- The dreamcore look ---------- */

async function applyLook(canvas, s) {
  await applyColour(canvas, s);
  if (s.glow) applyGlow(canvas, s.glow / 100);
  if (s.grain) applyGrain(canvas, s.grain / 100);
}

// Brightness, contrast, shadows, vibrance and tint. Works in strips so a
// full-size photo never needs a second full-size copy in memory.
async function applyColour(canvas, s) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  const gamma = 2 ** (-s.brightness / 100);
  const contrast = 1 + (s.contrast / 100) * 0.6;
  const lift = (s.shadows / 100) * 0.35;
  const vibrance = s.vibrance / 100;
  const tint = s.tint / 100;

  const tone = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    let v = (i / 255) ** gamma;
    v = Math.min(1, Math.max(0, 0.5 + (v - 0.5) * contrast));
    v += lift * (1 - v) ** 3;
    tone[i] = v * 255;
  }

  const strip = 256;
  for (let y = 0; y < height; y += strip) {
    const image = ctx.getImageData(0, y, width, Math.min(strip, height - y));
    const d = image.data;
    for (let i = 0; i < d.length; i += 4) {
      let r = tone[d[i]];
      let g = tone[d[i + 1]];
      let b = tone[d[i + 2]];
      const light = 0.299 * r + 0.587 * g + 0.114 * b;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);

      // Vibrance: muted colours get more of a boost than vivid ones.
      const boost = 1 + (max ? vibrance * (min / max) : 0);
      r = light + (r - light) * boost;
      g = light + (g - light) * boost;
      b = light + (b - light) * boost;

      // Tint: lavender in the shadows, moving to pink in the highlights.
      const l = light / 255;
      d[i] = r + tint * (14 + 24 * l);
      d[i + 1] = g - tint * 22;
      d[i + 2] = b + tint * (44 - 14 * l);
    }
    ctx.putImageData(image, 0, y);
    await pause(); // keep the page responsive
  }
}

// A blurred copy, screened over the photo. The blur is done on a small copy,
// which is quick and gives the same glow at preview and full size.
function applyGlow(canvas, amount) {
  const scale = Math.min(1, 320 / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const small = toCanvas(canvas, w, h);
  const sctx = small.getContext('2d');
  const image = sctx.getImageData(0, 0, w, h);
  const radius = Math.max(1, Math.round(Math.max(w, h) * 0.02));
  for (let pass = 0; pass < 3; pass++) {
    boxBlur(image.data, w, h, 4, w * 4, radius); // rows
    boxBlur(image.data, h, w, w * 4, 4, radius); // columns
  }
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

function boxBlur(data, length, lines, step, lineStep, radius) {
  const source = new Uint8ClampedArray(length);
  const at = (i) => source[Math.min(length - 1, Math.max(0, i))];
  for (let line = 0; line < lines; line++) {
    for (let channel = 0; channel < 3; channel++) {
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

let grainTile;
function applyGrain(canvas, amount) {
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
  const scale = Math.max(1, Math.max(canvas.width, canvas.height) / PREVIEW_SIZE);
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = amount * 0.6;
  ctx.scale(scale, scale);
  ctx.fillStyle = ctx.createPattern(grainTile, 'repeat');
  ctx.fillRect(0, 0, canvas.width / scale, canvas.height / scale);
  ctx.restore();
}

/* ---------- Photos ---------- */

function addPhoto(file) {
  const card = $('card').content.firstElementChild.cloneNode(true);
  const photo = {
    file,
    card,
    img: card.querySelector('img'),
    badge: card.querySelector('.badge'),
    toggle: card.querySelector('.photo'),
    download: card.querySelector('.download'),
    originalUrl: null, // small preview of the original
    editedUrl: null, // small preview of the edit
    version: -1,
    showOriginal: false,
    removed: false,
  };
  photo.img.alt = file.name;
  photo.toggle.setAttribute('aria-label', `Show original of ${file.name}`);
  photo.download.setAttribute('aria-label', `Download ${file.name}`);
  card.querySelector('.remove').setAttribute('aria-label', `Remove ${file.name}`);

  photo.toggle.onclick = () => {
    photo.showOriginal = !photo.showOriginal;
    showPhoto(photo);
  };
  photo.download.onclick = () => downloadPhoto(photo);
  card.querySelector('.remove').onclick = () => removePhoto(photo);

  photos.push(photo);
  $('grid').append(card);
  enqueue(() => renderPreview(photo));
}

function showPhoto(photo) {
  photo.img.src = photo.showOriginal ? photo.originalUrl : photo.editedUrl;
  photo.badge.textContent = photo.showOriginal ? 'Original' : 'Edited';
  photo.toggle.setAttribute('aria-pressed', photo.showOriginal);
}

function removePhoto(photo) {
  photo.removed = true;
  photo.card.remove();
  photos.splice(photos.indexOf(photo), 1);
  URL.revokeObjectURL(photo.originalUrl);
  URL.revokeObjectURL(photo.editedUrl);
  showStatus();
}

async function renderPreview(photo) {
  if (photo.removed || photo.version === settingsVersion) return;
  const version = settingsVersion;
  let canvas;
  try {
    if (!photo.originalUrl) await makeOriginalPreview(photo);
    const img = await loadImage(photo.originalUrl);
    canvas = toCanvas(img, img.naturalWidth, img.naturalHeight);
    await applyLook(canvas, { ...settings });
    const blob = await toJpeg(canvas);
    if (photo.removed) return;
    const oldUrl = photo.editedUrl;
    photo.editedUrl = URL.createObjectURL(blob);
    photo.version = version;
    photo.toggle.disabled = photo.download.disabled = false;
    showPhoto(photo);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
  } catch (error) {
    if (photo.removed) return;
    if (photo.editedUrl) {
      photo.badge.textContent = error.message;
    } else {
      // Never opened: drop it from the grid and carry on with the rest.
      console.warn(`Skipped ${photo.file.name}:`, error);
      skipped.push(photo.file.name);
      removePhoto(photo);
    }
  } finally {
    if (canvas) freeCanvas(canvas);
  }
}

// Opens the full photo once, then keeps only a small copy for editing.
async function makeOriginalPreview(photo) {
  const opened = await openPhoto(photo.file);
  try {
    const { source, width, height } = opened;
    const scale = Math.min(1, PREVIEW_SIZE / Math.max(width, height));
    const canvas = toCanvas(source,
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)));
    const blob = await toJpeg(canvas);
    freeCanvas(canvas);
    if (!photo.removed) photo.originalUrl = URL.createObjectURL(blob);
  } finally {
    opened.close();
  }
}

function downloadPhoto(photo) {
  const look = { ...settings };
  photo.download.disabled = true;
  photo.download.textContent = 'Saving…';
  enqueue(async () => {
    let canvas;
    try {
      if (photo.removed) return;
      const opened = await openPhoto(photo.file);
      try {
        canvas = toCanvas(opened.source, opened.width, opened.height);
      } finally {
        opened.close();
      }
      await applyLook(canvas, look);
      saveFile(await toJpeg(canvas), photo.file.name.replace(/\.[^.]+$/, '') + '-dreamcore.jpg');
    } catch (error) {
      photo.badge.textContent = `Download failed: ${error.message}`;
    } finally {
      if (canvas) freeCanvas(canvas);
      photo.download.disabled = false;
      photo.download.textContent = 'Download';
    }
  });
}

function saveFile(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

/* ---------- Controls ---------- */

let timer;
function settingsChanged() {
  settingsVersion++;
  clearTimeout(timer);
  timer = setTimeout(() => {
    for (const photo of photos) enqueue(() => renderPreview(photo));
  }, 150);
}

const inputs = {};

function setValue(name, value) {
  settings[name] = Number(value);
  inputs[name].range.value = value;
  inputs[name].output.textContent = value;
}

function usePreset() {
  for (const [name, , , , preset] of CONTROLS) setValue(name, preset);
  settingsChanged();
}

for (const [name, text, min, max] of CONTROLS) {
  const label = document.createElement('label');
  const range = document.createElement('input');
  const output = document.createElement('output');
  Object.assign(range, { type: 'range', id: name, min, max });
  range.oninput = () => {
    setValue(name, range.value);
    settingsChanged();
  };
  label.append(text, range, output);
  $('sliders').append(label);
  inputs[name] = { range, output };
}

$('preset').onclick = usePreset;
$('files').onchange = (event) => {
  skipped = [];
  for (const file of event.target.files) addPhoto(file);
  event.target.value = ''; // allows choosing the same photo again
};
usePreset();
