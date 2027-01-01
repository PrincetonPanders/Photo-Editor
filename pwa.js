'use strict';

// Makes the site an installable app that works offline and updates itself.
// Opened straight from disk, all of this is skipped.

const CHECK_EVERY = 60000; // at most one update check a minute

function setUpApp() {
  if (!location.protocol.startsWith('http') || !('serviceWorker' in navigator)) return;
  const worker = navigator.serviceWorker;
  let touched = false; // has the person started doing something?
  let lastCheck = Date.now();

  for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { touched = true; }, { once: true, capture: true });

  worker.addEventListener('message', ({ data }) => {
    if (data !== 'update-ready') return;
    // Reloading clears the board, so only do it unasked right after opening.
    if (touched || photos.length || opening || reloadedLately()) $('update').hidden = false;
    else reload();
  });
  $('updateNow').onclick = () => {
    if ((photos.length || opening) && !confirm('Update now? This clears the photos and edits on the board.')) return;
    reload();
  };
  $('updateLater').onclick = () => { $('update').hidden = true; };

  // Phones often bring the app back without reloading it, so check then too.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || Date.now() - lastCheck < CHECK_EVERY) return;
    lastCheck = Date.now();
    worker.controller?.postMessage('check');
    worker.getRegistration().then((registration) => registration?.update()).catch(() => {});
  });

  worker.register('sw.js', { updateViaCache: 'none' }).catch((error) => console.warn('Offline mode is unavailable:', error));
}

function reload() {
  try { sessionStorage.setItem('dreamcore-reloaded', Date.now()); } catch { /* storage is blocked */ }
  location.reload();
}

// Stops a failed update from reloading the page over and over.
function reloadedLately() {
  try { return Date.now() - sessionStorage.getItem('dreamcore-reloaded') < 60000; } catch { return true; }
}

setUpApp();
