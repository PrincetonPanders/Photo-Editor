'use strict';

// Opening, converting and saving image files.

const JPEG_QUALITY = 0.95;
const HEIC_TIMEOUT = 60000; // give up on a stuck HEIC photo after a minute

const pause = () => new Promise((resolve) => setTimeout(resolve));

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

// Width and height scaled down, if needed, so neither is over `size`.
function fitWithin(width, height, size) {
  const scale = Math.min(1, size / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

// Opens a photo onto a canvas. If `info` is given, its full width and height are stored there.
async function openAsCanvas(file, size = Infinity, info = {}) {
  const opened = await openPhoto(file);
  try {
    info.width = opened.width;
    info.height = opened.height;
    return toCanvas(opened.source, ...fitWithin(opened.width, opened.height, size));
  } finally {
    opened.close();
  }
}

// Downloads don't work reliably in iPhone home-screen apps, so those use the
// share sheet instead, which has "Save Image".
const SAVE_BY_SHARING = navigator.standalone === true && Boolean(navigator.canShare);

function saveFile(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
