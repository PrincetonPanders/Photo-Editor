'use strict';

// Loads photos, shows previews and saves the results.

const PREVIEW_SIZE = 1200; // longest side, in pixels
const DRAFT_SIZE = 480; // rougher preview while a control is moving
const JPEG_QUALITY = 0.95;
const HEIC_TIMEOUT = 60000; // give up on a stuck HEIC photo after a minute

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

// draft: a quick, smaller version for while a control is moving.
async function renderPreview(photo, draft = false) {
  if (photo.removed || photo.version === settingsVersion || (draft && !photo.originalUrl)) return;
  const version = settingsVersion;
  let canvas;
  try {
    if (!photo.originalUrl) await makeOriginalPreview(photo);
    const img = await loadImage(photo.originalUrl);
    const scale = draft ? Math.min(1, DRAFT_SIZE / Math.max(img.naturalWidth, img.naturalHeight)) : 1;
    canvas = toCanvas(img,
      Math.max(1, Math.round(img.naturalWidth * scale)),
      Math.max(1, Math.round(img.naturalHeight * scale)));
    await applyLook(canvas, structuredClone(settings));
    const blob = await toJpeg(canvas);
    if (photo.removed) return;
    const oldUrl = photo.editedUrl;
    photo.editedUrl = URL.createObjectURL(blob);
    if (!draft) photo.version = version;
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
  const look = structuredClone(settings);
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

/* ---------- Reacting to changes ---------- */

function isOnScreen(photo) {
  const box = photo.card.getBoundingClientRect();
  return box.bottom > 0 && box.top < innerHeight;
}

let draftQueued = false;
let timer;
function settingsChanged() {
  settingsVersion++;
  const version = settingsVersion;

  // Straight away: rough previews of the photos on screen. Changes that arrive
  // while these are waiting share the same turn, so they never pile up.
  if (!draftQueued) {
    draftQueued = true;
    enqueue(async () => {
      draftQueued = false;
      for (const photo of photos.filter(isOnScreen)) await renderPreview(photo, true);
    });
  }

  // Once things settle: sharp previews of everything, on-screen photos first.
  clearTimeout(timer);
  timer = setTimeout(() => {
    const ordered = [...photos].sort((a, b) => isOnScreen(b) - isOnScreen(a));
    for (const photo of ordered) {
      enqueue(() => (version === settingsVersion ? renderPreview(photo) : null));
    }
  }, 250);
}

$('files').onchange = (event) => {
  skipped = [];
  for (const file of event.target.files) addPhoto(file);
  event.target.value = ''; // allows choosing the same photo again
};
setUpControls(settingsChanged);
