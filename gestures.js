'use strict';

// Drag to pan, pinch or scroll to zoom. Used by the board and the viewer.
// `view` is { x, y, zoom }: where the content's top-left corner sits on screen.
// Options: view, limits() -> [min, max] zoom, update(), onTap(target, event), and
// for moving items: onHold(target) -> true to start, onMove(dx, dy), onDrop().

const HOLD_TIME = 400;
const TAP_SLOP = 8; // how far a finger may wobble and still count as a tap

function panZoom(element, options) {
  const { view } = options;
  const pointers = new Map();
  let target = null;
  let moved = false;
  let holding = false;
  let holdTimer;

  function zoomAt(x, y, factor) {
    const [min, max] = options.limits();
    const zoom = Math.min(max, Math.max(min, view.zoom * factor));
    view.x = x - ((x - view.x) * zoom) / view.zoom;
    view.y = y - ((y - view.y) * zoom) / view.zoom;
    view.zoom = zoom;
  }

  function twoFingers() {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }

  element.addEventListener('pointerdown', (event) => {
    if (event.button || holding || pointers.size === 2) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    clearTimeout(holdTimer);
    if (pointers.size === 2) {
      moved = true;
      for (const id of pointers.keys()) element.setPointerCapture(id);
      return;
    }
    moved = false;
    target = event.target;
    if (options.onHold) {
      holdTimer = setTimeout(() => {
        holding = options.onHold(target);
        if (holding) element.setPointerCapture(event.pointerId);
      }, HOLD_TIME);
    }
  });

  element.addEventListener('pointermove', (event) => {
    const point = pointers.get(event.pointerId);
    if (!point) return;
    if (event.pointerType === 'mouse' && !event.buttons) { // released outside the window
      finish(event);
      return;
    }
    const dx = event.clientX - point.x;
    const dy = event.clientY - point.y;
    if (holding) {
      options.onMove(dx / view.zoom, dy / view.zoom);
    } else if (!moved && Math.hypot(dx, dy) < TAP_SLOP) {
      return;
    } else if (pointers.size === 1) {
      if (!moved) {
        moved = true;
        clearTimeout(holdTimer);
        element.setPointerCapture(event.pointerId); // also stops a button under the finger being clicked
      }
      view.x += dx;
      view.y += dy;
    }
    const before = pointers.size === 2 && twoFingers();
    point.x = event.clientX;
    point.y = event.clientY;
    if (before) {
      const after = twoFingers();
      view.x += after.x - before.x;
      view.y += after.y - before.y;
      zoomAt(after.x, after.y, after.gap / before.gap);
    }
    if (!holding) options.update();
  });

  function finish(event) {
    if (!pointers.delete(event.pointerId)) return;
    clearTimeout(holdTimer);
    if (holding) {
      holding = false;
      options.onDrop();
    } else if (!moved && event.type === 'pointerup' && !target.closest('button')) {
      options.onTap(target, event);
    }
  }
  element.addEventListener('pointerup', finish);
  element.addEventListener('pointercancel', finish);

  element.addEventListener('wheel', (event) => {
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
    // Trackpad pinches arrive as small ctrl+scroll steps.
    const amount = Math.min(150, Math.max(-150, event.ctrlKey ? pixels * 5 : pixels));
    zoomAt(event.clientX, event.clientY, Math.exp(-amount * 0.002));
    options.update();
  }, { passive: false });

  element.addEventListener('contextmenu', (event) => event.preventDefault());

  return { zoomAt };
}
