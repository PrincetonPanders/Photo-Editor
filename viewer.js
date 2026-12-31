'use strict';

// Full-screen look at one photo. The board underneath is never touched, so
// closing goes back to exactly the same spot.

const VIEW_SIZE = 2400; // sharper than the board, but still safe for phones

const viewer = {
  photo: null,
  urls: null, // { original, edited } once the sharper version is ready
  showOriginal: false,
  view: { x: 0, y: 0, zoom: 1 }, // zoom 1 = the photo's full size
  lastTap: 0,
};

function fitZoom() {
  const { width, height } = viewer.photo;
  return Math.min(innerWidth / width, innerHeight / height);
}

function updateViewer() {
  const { view, photo } = viewer;
  // Centre the photo when it's smaller than the screen; otherwise no gaps at the edges.
  const keepIn = (at, size, screen) => (size <= screen ? (screen - size) / 2 : Math.min(0, Math.max(screen - size, at)));
  view.x = keepIn(view.x, photo.width * view.zoom, innerWidth);
  view.y = keepIn(view.y, photo.height * view.zoom, innerHeight);
  $('viewerImage').style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
}

function showViewerImage() {
  const { photo, urls, showOriginal } = viewer;
  $('viewerImage').src = showOriginal ? (urls?.original || photo.originalUrl) : (urls?.edited || photo.editedUrl);
  $('viewerOriginal').textContent = showOriginal ? 'Show edited' : 'Show original';
}

function openViewer(photo) {
  viewer.photo = photo;
  viewer.showOriginal = false;
  viewer.view.zoom = fitZoom();
  const image = $('viewerImage');
  image.style.width = `${photo.width}px`;
  image.style.height = `${photo.height}px`;
  image.alt = photo.file.name;
  $('viewerNote').textContent = 'Sharpening…';
  showDownloadState(photo);
  showViewerImage();
  updateViewer();
  $('viewer').showModal();
  history.pushState({ viewer: true }, ''); // the phone's Back button closes the viewer
  enqueue(() => sharpenViewer(photo));
}

async function sharpenViewer(photo) {
  if (viewer.photo !== photo || viewer.urls) return;
  let canvas;
  try {
    canvas = await openAsCanvas(photo.file, VIEW_SIZE);
    const original = await toJpeg(canvas);
    await applyLook(canvas, structuredClone(photo.look), Math.max(photo.width, photo.height));
    const edited = await toJpeg(canvas);
    if (viewer.photo !== photo) return;
    viewer.urls = { original: URL.createObjectURL(original), edited: URL.createObjectURL(edited) };
    showViewerImage();
    $('viewerNote').textContent = '';
  } catch (error) {
    console.warn(error);
    if (viewer.photo === photo) $('viewerNote').textContent = 'Showing a smaller preview';
  } finally {
    if (canvas) freeCanvas(canvas);
  }
}

function closeViewer() {
  if (!viewer.photo) return;
  const { urls } = viewer;
  viewer.photo = viewer.urls = null;
  $('viewer').close();
  $('viewerImage').removeAttribute('src');
  if (urls) Object.values(urls).forEach((url) => URL.revokeObjectURL(url));
}

function setUpViewer() {
  const gestures = panZoom($('viewerStage'), {
    view: viewer.view,
    limits: () => [fitZoom(), Math.max(fitZoom() * 8, 1)],
    update: updateViewer,
    onTap(target, event) { // double tap zooms in, or back out
      if (event.timeStamp - viewer.lastTap < 350) {
        const zoomedIn = viewer.view.zoom > fitZoom() * 1.05;
        gestures.zoomAt(event.clientX, event.clientY, zoomedIn ? 0 : 3);
        updateViewer();
        viewer.lastTap = 0;
      } else {
        viewer.lastTap = event.timeStamp;
      }
    },
  });
  $('viewerClose').onclick = () => history.back();
  $('viewer').oncancel = (event) => { // Escape key
    event.preventDefault();
    history.back();
  };
  addEventListener('popstate', closeViewer);
  $('viewerDownload').onclick = () => downloadPhoto(viewer.photo);
  $('viewerOriginal').onclick = () => {
    viewer.showOriginal = !viewer.showOriginal;
    showViewerImage();
  };
  addEventListener('resize', () => {
    if (!viewer.photo) return;
    viewer.view.zoom = Math.max(viewer.view.zoom, fitZoom());
    updateViewer();
  });
}
