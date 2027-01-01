'use strict';

// The board, its photos, selecting, previews and downloads.

const PREVIEW_SIZE = 900; // longest side of the pictures on the board, in pixels
const DRAFT_SIZE = 480; // rougher preview while a control is moving
const CARD_SIZE = 260; // longest side of a photo on the board, before zooming
const CARD_MIN_WIDTH = 170; // leaves room for the buttons under narrow photos
const CARD_BAR = 60; // height of the buttons under a photo
const CARD_GAP = 20;

const photos = [];
let selected = null;
let skipped = []; // names of unreadable files in the latest batch

/* ---------- One-at-a-time queue ---------- */

let queue = Promise.resolve();
let pending = 0;
let opening = 0; // photos chosen but not on the board yet

function enqueue(job) {
  pending++;
  showStatus();
  queue = queue.then(job).catch(console.error).then(() => {
    pending--;
    showStatus();
  });
}

function showStatus() {
  let text = '';
  if (opening) text = `Opening ${opening} ${opening === 1 ? 'photo' : 'photos'}…`;
  else if (pending) text = 'Working…';
  else if (photos.length && !selected) text = 'Tap a photo to select it. Hold to move it.';
  $('status').textContent = text;
  $('empty').hidden = photos.length > 0 || opening > 0;
  $('showAll').hidden = !photos.length;
  $('skipped').hidden = !skipped.length;
  $('skippedText').textContent = `Skipped ${skipped.length} ${skipped.length === 1 ? 'file' : 'files'} that couldn't be read: ${skipped.join(', ')}`;
}

/* ---------- Board ---------- */

const NOTES_ROW = 56; // the "Show all" row under the title bar
const isPhone = () => innerWidth < 800;
let boardMoved = false; // has the board been panned or zoomed yet?
const view = { x: innerWidth / 2, y: innerHeight / 2, zoom: isPhone() ? 0.7 : 1 };

function updateBoard() {
  const { x, y, zoom } = view;
  $('world').style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  $('world').style.setProperty('--unzoom', 1 / zoom);
  let dots = 40 * zoom;
  while (dots < 20) dots *= 2;
  $('board').style.backgroundSize = `${dots}px ${dots}px, 100% 100%`;
  $('board').style.backgroundPosition = `${x}px ${y}px, 0 0`;
}

// The part of the screen not covered by the title bar or the panel.
function openArea() {
  const panel = $('panel').getBoundingClientRect();
  const top = document.querySelector('header').getBoundingClientRect().bottom + NOTES_ROW;
  return isPhone()
    ? { left: 0, top, right: innerWidth, bottom: panel.top }
    : { left: 0, top, right: panel.left, bottom: innerHeight };
}

// Finds the open space nearest the middle of the current view, by checking
// wider and wider rings of positions around it.
function findSpace(width, height) {
  const area = openArea();
  const across = (area.right - area.left) / view.zoom;
  const down = Math.max(100, area.bottom - area.top) / view.zoom;
  const startX = ((area.left + area.right) / 2 - view.x) / view.zoom - width / 2;
  const startY = ((area.top + area.bottom) / 2 - view.y) / view.zoom - height / 2;
  const isFree = (x, y) => photos.every((p) =>
    x >= p.x + p.w + CARD_GAP || p.x >= x + width + CARD_GAP
    || y >= p.y + p.h + CARD_GAP || p.y >= y + height + CARD_GAP);

  const step = 20;
  let best = null;
  // Distances are relative to the screen's shape, so the view fills up first.
  for (let ring = 0; !best || (ring * step) / Math.max(across, down) < best.distance; ring++) {
    for (let i = -ring; i <= ring; i++) {
      const edge = Math.abs(i) === ring;
      for (let j = -ring; j <= ring; j += edge ? 1 : Math.max(1, ring * 2)) {
        const distance = Math.hypot((i * step) / across, (j * step) / down);
        if (best && distance >= best.distance) continue;
        const x = startX + i * step;
        const y = startY + j * step;
        if (isFree(x, y)) best = { x, y, distance };
      }
    }
  }
  return best;
}

function placeCard(photo) {
  photo.card.style.left = `${photo.x}px`;
  photo.card.style.top = `${photo.y}px`;
}

function showAll() {
  const area = openArea();
  const left = Math.min(...photos.map((p) => p.x));
  const top = Math.min(...photos.map((p) => p.y));
  const width = Math.max(...photos.map((p) => p.x + p.w)) - left;
  const height = Math.max(...photos.map((p) => p.y + p.h)) - top;
  const margin = 16;
  const zoom = Math.min((area.right - area.left - margin * 2) / width, (area.bottom - area.top - margin * 2) / height);
  view.zoom = Math.min(1, Math.max(boardLimits()[0], zoom));
  view.x = (area.left + area.right) / 2 - (left + width / 2) * view.zoom;
  view.y = (area.top + area.bottom) / 2 - (top + height / 2) * view.zoom;
  updateBoard();
}

const boardLimits = () => [0.08, 4];

// Slides the board only if the middle of the photo is hidden.
function bringIntoView(photo) {
  const area = openArea();
  const x = view.x + (photo.x + photo.w / 2) * view.zoom;
  const y = view.y + (photo.y + (photo.h - CARD_BAR) / 2) * view.zoom;
  if (x < area.left || x > area.right) view.x += (area.left + area.right) / 2 - x;
  if (y < area.top || y > area.bottom) view.y += (area.top + area.bottom) / 2 - y;
  updateBoard();
}

function isOnScreen(photo) {
  const box = photo.card.getBoundingClientRect();
  return box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
}

const photoAt = (target) => photos.find((photo) => photo.card.contains(target));

function setUpBoard() {
  let moving = null;
  panZoom($('board'), {
    view,
    limits: boardLimits,
    update() {
      boardMoved = true;
      updateBoard();
    },
    onTap: (target) => select(photoAt(target) || null),
    onHold(target) {
      moving = target.closest('button') ? null : photoAt(target);
      if (!moving) return false;
      moving.card.classList.add('moving');
      $('world').append(moving.card); // bring to the front
      navigator.vibrate?.(15);
      return true;
    },
    onMove(dx, dy) {
      moving.x += dx;
      moving.y += dy;
      placeCard(moving);
    },
    onDrop() {
      moving.card.classList.remove('moving');
      moving = null;
    },
  });
  // Tabbing to a photo must move the board, not scroll it.
  $('board').addEventListener('scroll', () => $('board').scrollTo(0, 0));
  $('board').addEventListener('focusin', (event) => {
    const photo = photoAt(event.target);
    if (photo && event.target.matches(':focus-visible')) bringIntoView(photo);
  });
  updateBoard();
}

/* ---------- Selecting: edit one photo or all of them ---------- */

function select(photo) {
  if (selected === photo) return;
  if (selected) {
    selected.card.classList.remove('selected');
    selected.frame.setAttribute('aria-pressed', false);
    if (selected.showOriginal) toggleOriginal(selected);
  }
  selected = photo;
  if (photo) {
    photo.card.classList.add('selected');
    photo.frame.setAttribute('aria-pressed', true);
    bringIntoView(photo);
  }
  showPanel();
  showStatus();
}

// Points the panel at the selected photo, or at all of them.
function showPanel() {
  const count = photos.length;
  $('mode').textContent = selected ? 'Editing only this photo'
    : count > 1 ? `Editing all ${count} photos` : count ? 'Editing all photos' : 'Adjustments';
  $('modeName').textContent = selected ? selected.file.name
    : count ? 'Tap a photo to edit just that one' : 'Choose photos to start';
  $('panel').classList.toggle('single', Boolean(selected));
  $('panelBody').inert = !count;
  $('selectionTools').hidden = !selected;
  if (selected) $('original').textContent = selected.showOriginal ? 'Show edited' : 'Show original';

  const looks = selected ? [selected.look] : photos.map((photo) => photo.look);
  if (!looks.length) looks.push(cleanSettings(DREAMCORE));
  const mixedKeys = Object.keys(looks[0]).filter((key) => {
    const first = JSON.stringify(looks[0][key]);
    return looks.some((look) => JSON.stringify(look[key]) !== first);
  });
  showSettings(looks[0], mixedKeys);
}

// Copies just the changed settings, leaving each photo's others alone.
function settingsChanged(keys) {
  for (const photo of selected ? [selected] : photos) {
    for (const key of keys) photo.look[key] = structuredClone(settings[key]);
    photo.wanted++;
    if (photo.showOriginal) toggleOriginal(photo);
    if (photo.ready) {
      photo.ready = null; // finished before this change
      showDownloadState(photo);
    }
  }
  refreshPreviews();
}

/* ---------- Photos ---------- */

function addPhoto(file) {
  opening++;
  enqueue(async () => {
    const photo = {
      file,
      look: cleanSettings(DREAMCORE),
      wanted: 1, // goes up with every change to the look
      rendered: 0, // the change shown by the sharp preview
      drafted: 0, // the change shown by the rough preview
      showOriginal: false,
      removed: false,
    };
    try {
      await makeOriginalPreview(photo);
      makeCard(photo);
      await renderPreview(photo);
      if (!photo.editedUrl) throw photo.error;
      Object.assign(photo, findSpace(photo.w, photo.h));
      placeCard(photo);
      photos.push(photo);
      $('world').append(photo.card);
      if (!selected) showPanel();
    } catch (error) {
      // Couldn't be opened: carry on with the rest.
      console.warn(`Skipped ${file.name}:`, error);
      if (photo.originalUrl) URL.revokeObjectURL(photo.originalUrl);
      skipped.push(file.name);
    } finally {
      opening--;
      // Start with the whole first batch showing, unless already looking around.
      if (!opening && !boardMoved && photos.length) {
        boardMoved = true;
        showAll();
      }
    }
  });
}

function makeCard(photo) {
  const { file } = photo;
  const card = $('card').content.firstElementChild.cloneNode(true);
  Object.assign(photo, {
    card,
    frame: card.querySelector('.photo'),
    img: card.querySelector('img'),
    badge: card.querySelector('.badge'),
    download: card.querySelector('.download'),
  });
  const scale = CARD_SIZE / Math.max(photo.width, photo.height);
  const imageHeight = Math.max(40, Math.round(photo.height * scale));
  photo.w = Math.max(CARD_MIN_WIDTH, Math.round(photo.width * scale));
  photo.h = imageHeight + CARD_BAR;
  card.style.width = `${photo.w}px`;
  photo.frame.style.height = `${imageHeight}px`;

  photo.img.alt = file.name;
  photo.frame.setAttribute('aria-label', `Select ${file.name}`);
  photo.frame.onkeydown = (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    select(selected === photo ? null : photo);
  };
  photo.download.setAttribute('aria-label', `Download ${file.name}`);
  photo.download.onclick = () => downloadPhoto(photo);
  card.querySelector('.view').onclick = () => openViewer(photo);
  const remove = card.querySelector('.remove');
  remove.setAttribute('aria-label', `Remove ${file.name}`);
  remove.onclick = () => removePhoto(photo);
}

function removePhoto(photo) {
  const edited = JSON.stringify(photo.look) !== JSON.stringify(cleanSettings(DREAMCORE));
  if (edited && !confirm(`Remove ${photo.file.name} and its edits from the board?`)) return;
  if (selected === photo) select(null);
  photo.removed = true;
  photo.card.remove();
  photos.splice(photos.indexOf(photo), 1);
  URL.revokeObjectURL(photo.originalUrl);
  URL.revokeObjectURL(photo.editedUrl);
  if (!selected) showPanel();
  showStatus();
}

function showPhoto(photo) {
  photo.img.src = photo.showOriginal ? photo.originalUrl : photo.editedUrl;
  photo.badge.textContent = 'Original';
  photo.badge.hidden = !photo.showOriginal;
}

function toggleOriginal(photo) {
  photo.showOriginal = !photo.showOriginal;
  showPhoto(photo);
  if (selected === photo) $('original').textContent = photo.showOriginal ? 'Show edited' : 'Show original';
}

// Opens the full photo once, then keeps only a small copy for the board.
async function makeOriginalPreview(photo) {
  const canvas = await openAsCanvas(photo.file, PREVIEW_SIZE, photo);
  try {
    photo.originalUrl = URL.createObjectURL(await toJpeg(canvas));
  } finally {
    freeCanvas(canvas);
  }
}

/* ---------- Previews ---------- */

// draft: a quick, smaller version for while a control is moving.
async function renderPreview(photo, draft = false) {
  const { wanted } = photo;
  if (photo.removed || photo.rendered === wanted || (draft && photo.drafted === wanted)) return;
  let canvas;
  try {
    const img = await loadImage(photo.originalUrl);
    canvas = toCanvas(img, ...fitWithin(img.naturalWidth, img.naturalHeight, draft ? DRAFT_SIZE : Infinity));
    await applyLook(canvas, structuredClone(photo.look), Math.max(photo.width, photo.height));
    const blob = await toJpeg(canvas);
    if (photo.removed) return;
    const oldUrl = photo.editedUrl;
    photo.editedUrl = URL.createObjectURL(blob);
    photo[draft ? 'drafted' : 'rendered'] = wanted;
    showPhoto(photo);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
  } catch (error) {
    if (photo.removed) return;
    photo.error = error;
    showProblem(photo, error.message);
  } finally {
    if (canvas) freeCanvas(canvas);
  }
}

function showProblem(photo, text) {
  photo.badge.textContent = text;
  photo.badge.hidden = false;
}

let draftQueued = false;
let settleTimer;
let batch = 0;
function refreshPreviews() {
  // Straight away: rough previews of the photos on screen. Changes that arrive
  // while these are waiting share the same turn, so they never pile up.
  if (!draftQueued) {
    draftQueued = true;
    enqueue(async () => {
      draftQueued = false;
      for (const photo of photos.filter(isOnScreen)) await renderPreview(photo, true);
    });
  }

  // Once things settle: sharp previews of everything that changed, on-screen first.
  clearTimeout(settleTimer);
  const id = ++batch;
  settleTimer = setTimeout(() => {
    const ordered = photos.filter((photo) => photo.rendered !== photo.wanted)
      .sort((a, b) => isOnScreen(b) - isOnScreen(a));
    for (const photo of ordered) enqueue(() => (id === batch ? renderPreview(photo) : null));
  }, 250);
}

/* ---------- Downloads ---------- */

function showDownloadState(photo) {
  const buttons = [photo.download];
  if (viewer.photo === photo) buttons.push($('viewerDownload'));
  for (const button of buttons) {
    button.disabled = Boolean(photo.saving);
    button.textContent = photo.saving ? 'Saving…' : photo.ready ? 'Save photo' : 'Download';
  }
}

// Goes back to the original file and edits it at full size.
function downloadPhoto(photo) {
  if (photo.ready) {
    sharePhoto(photo);
    return;
  }
  const look = structuredClone(photo.look);
  photo.saving = true;
  showDownloadState(photo);
  enqueue(async () => {
    let canvas;
    try {
      if (photo.removed) return;
      canvas = await openAsCanvas(photo.file);
      await applyLook(canvas, look);
      const blob = await toJpeg(canvas);
      const name = photo.file.name.replace(/\.[^.]+$/, '') + '-dreamcore.jpg';
      if (SAVE_BY_SHARING) {
        photo.ready = new File([blob], name, { type: 'image/jpeg' });
        sharePhoto(photo, true);
      } else {
        saveFile(blob, name);
      }
    } catch (error) {
      showDownloadProblem(photo, error);
    } finally {
      if (canvas) freeCanvas(canvas);
      photo.saving = false;
      showDownloadState(photo);
    }
  });
}

function showDownloadProblem(photo, error) {
  const text = `Download failed: ${error.message}`;
  showProblem(photo, text);
  if (viewer.photo === photo) $('viewerNote').textContent = text;
}

// Opens the iPhone share sheet. That's only allowed shortly after a tap, so if
// the photo took a while, the button changes to "Save photo" for a second tap.
async function sharePhoto(photo, automatic = false) {
  const file = photo.ready;
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    if (error.name !== 'AbortError') { // AbortError: the sheet was closed
      if (!automatic) showDownloadProblem(photo, error);
      return;
    }
  }
  if (photo.ready === file) photo.ready = null;
  showDownloadState(photo);
}

/* ---------- Start ---------- */

$('files').onchange = (event) => {
  skipped = [];
  for (const file of event.target.files) addPhoto(file);
  event.target.value = ''; // allows choosing the same photo again
};
$('showAll').onclick = showAll;
$('skippedClose').onclick = () => { skipped = []; showStatus(); };
$('original').onclick = () => toggleOriginal(selected);
$('deselect').onclick = () => select(null);
$('panel').open = !isPhone(); // phones start with the whole board showing
$('panel').addEventListener('toggle', () => { if ($('panel').open && selected) bringIntoView(selected); });

setUpControls(settingsChanged);
setUpBoard();
setUpViewer();
showPanel();
showStatus();
