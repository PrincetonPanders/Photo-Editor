'use strict';

// Builds the adjustment panel. `settings` holds what the panel is showing;
// app.js decides which photos a change goes to.

const $ = (id) => document.getElementById(id);
const SAVED_PRESET = 'dreamcore-editor-preset';
const SLIDERS = { // key: [label, minimum, maximum, step]
  exposure: ['Exposure', -5, 5, 0.05],
  contrast: ['Contrast', -100, 100],
  highlights: ['Highlights', -100, 100],
  shadows: ['Shadows', -100, 100],
  whites: ['Whites', -100, 100],
  blacks: ['Blacks', -100, 100],
  temp: ['Temperature', -100, 100],
  tint: ['Tint', -100, 100],
  vibrance: ['Vibrance', -100, 100],
  saturation: ['Saturation', -100, 100],
  texture: ['Texture', -100, 100],
  clarity: ['Clarity', -100, 100],
  dehaze: ['Dehaze', -100, 100],
  vignette: ['Vignette', -100, 100],
  glow: ['Soft glow', 0, 100],
  grain: ['Grain', 0, 100],
};
const HSL = [['h', 'Hue'], ['s', 'Saturation'], ['l', 'Luminance']];
const GRADES = ['shadows', 'midtones', 'highlights'];

// Every setting and its allowed range. Zero always means "no change".
const RANGES = {};
for (const [key, [, min, max]] of Object.entries(SLIDERS)) RANGES[key] = [min, max];
for (const [name] of MIX_COLORS) for (const [part] of HSL) RANGES[`mix_${name}_${part}`] = [-100, 100];
for (const name of GRADES) {
  RANGES[`grade_${name}_h`] = [0, 360];
  RANGES[`grade_${name}_s`] = [0, 100];
  RANGES[`grade_${name}_l`] = [-100, 100];
}

// Anything not listed is zero.
const DREAMCORE = {
  exposure: 0.6,
  contrast: -30,
  highlights: -54,
  shadows: 34,
  whites: 13,
  blacks: 78,
  curve: [[0, 49], [69, 60], [111, 87], [182, 158], [219, 209], [255, 234]],
  temp: -8,
  tint: 5,
  vibrance: 46,
  saturation: 49,
  mix_red_h: 5, mix_red_s: -9,
  mix_orange_h: 13, mix_orange_s: -13,
  mix_yellow_h: -6, mix_yellow_s: 6, mix_yellow_l: -9,
  mix_green_s: 26,
  mix_aqua_h: 10, mix_aqua_s: 14,
  mix_blue_s: -13, mix_blue_l: 13,
  mix_purple_s: 15,
  mix_magenta_h: 18, mix_magenta_s: -3,
  grade_highlights_h: 286,
  grade_highlights_s: 19,
  clarity: -57,
  dehaze: -22,
  grain: 72,
};

const straightCurve = () => [[0, 0], [255, 255]];
const settings = {};
const mixed = new Set(); // settings that differ between the photos being edited
const refreshers = []; // each one updates part of the panel from settings
let onChange = () => {};
let curvePoint = -1; // selected point on the curve

function refreshPanel() {
  for (const refresh of refreshers) refresh();
}

function changed(...keys) {
  for (const key of keys) mixed.delete(key);
  refreshPanel();
  onChange(keys);
}

// A complete set of settings. Anything missing or invalid becomes "no change".
function cleanSettings(values) {
  const clean = {};
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const value = Number(values[key]);
    clean[key] = Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 0;
  }
  clean.curve = validCurve(values.curve) ? values.curve.map((p) => [...p]) : straightCurve();
  return clean;
}

// Shows settings in the panel without changing any photo.
function showSettings(values, mixedKeys = []) {
  Object.assign(settings, structuredClone(values));
  mixed.clear();
  for (const key of mixedKeys) mixed.add(key);
  curvePoint = -1;
  refreshPanel();
}

function useSettings(values) {
  Object.assign(settings, cleanSettings(values));
  curvePoint = -1;
  changed(...Object.keys(settings));
}

function validCurve(points) {
  return Array.isArray(points) && points.length >= 2 && points.every((p, i) =>
    Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v) && v >= 0 && v <= 255)
    && (i === 0 || p[0] > points[i - 1][0]));
}

/* ---------- Building blocks ---------- */

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// getKey is a function because the mixer's sliders switch between colours.
function slider(label, [min, max], step, getKey) {
  const range = element('input', { type: 'range', min, max, step });
  const output = element('output');
  range.oninput = () => {
    settings[getKey()] = Number(range.value);
    changed(getKey());
  };
  refreshers.push(() => {
    const value = settings[getKey()];
    range.value = value;
    output.textContent = mixed.has(getKey()) ? 'Mixed' : (value > 0 && min < 0 ? '+' : '') + (step < 1 ? value.toFixed(2) : value);
  });
  return element('label', { className: 'slider' }, label, range, output);
}

function section(title, keys, ...content) {
  const reset = element('button', { type: 'button', className: 'reset', textContent: `Reset ${title.toLowerCase()}` });
  reset.onclick = () => {
    for (const key of keys) settings[key] = key === 'curve' ? straightCurve() : 0;
    changed(...keys);
  };
  const dot = element('span', { className: 'dot', title: 'Edited' });
  refreshers.push(() => {
    dot.hidden = !keys.some((key) => mixed.has(key) || (key === 'curve'
      ? JSON.stringify(settings.curve) !== JSON.stringify(straightCurve())
      : settings[key] && !(key.startsWith('grade_') && key.endsWith('_h')))); // hue alone does nothing
  });
  const details = element('details', { className: 'section' },
    element('summary', {}, title, dot), ...content, reset);
  details.setAttribute('name', 'section'); // opening one closes the others
  $('sections').append(details);
}

function sliderSection(title, keys) {
  section(title, keys, ...keys.map((key) => {
    const [label, , , step = 1] = SLIDERS[key];
    return slider(label, RANGES[key], step, () => key);
  }));
}

/* ---------- Point curve ---------- */

function curveSection() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '-8 -8 271 271');
  svg.setAttribute('class', 'curve');
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('role', 'application');
  svg.setAttribute('aria-label', 'Point curve. Arrow keys move the selected point, Delete removes it.');
  svg.innerHTML = '<path class="lines" d="M0 0H255V255H0ZM63.75 0V255M127.5 0V255M191.25 0V255M0 63.75H255M0 127.5H255M0 191.25H255M0 255L255 0"/><path class="line"/><g></g>';
  const line = svg.querySelector('.line');
  const dots = svg.querySelector('g');
  const remove = element('button', { type: 'button', textContent: 'Remove point' });
  const help = element('p', { className: 'help' });

  const isEnd = (i) => i <= 0 || i >= settings.curve.length - 1;

  function move(i, x, y) {
    const points = settings.curve;
    const low = i ? points[i - 1][0] + 4 : 0;
    const high = i < points.length - 1 ? points[i + 1][0] - 4 : 255;
    points[i] = [Math.round(Math.min(high, Math.max(low, x))), Math.round(Math.min(255, Math.max(0, y)))];
    changed('curve');
  }

  function position(event) {
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
    return [p.x, 255 - p.y];
  }

  svg.onpointerdown = (event) => {
    if (!event.isPrimary) return;
    const points = settings.curve;
    const [x, y] = position(event);
    const reach = 22 / svg.getScreenCTM().a; // finger-sized target
    const distances = points.map((p) => Math.hypot(p[0] - x, p[1] - y));
    const nearest = distances.indexOf(Math.min(...distances));
    if (distances[nearest] <= reach) {
      curvePoint = nearest;
      refreshPanel();
    } else {
      let i = points.findIndex((p) => p[0] > x);
      if (i === -1) i = points.length;
      // Needs room next to its neighbours, inside the two end points.
      if (i === 0 || i === points.length || points[i][0] - points[i - 1][0] < 8) return;
      points.splice(i, 0, [x, y]);
      curvePoint = i;
      move(i, x, y);
    }
    svg.setPointerCapture(event.pointerId);
  };
  svg.onpointermove = (event) => {
    if (svg.hasPointerCapture(event.pointerId) && settings.curve[curvePoint]) move(curvePoint, ...position(event));
  };

  remove.onclick = () => {
    if (isEnd(curvePoint)) return;
    settings.curve.splice(curvePoint, 1);
    curvePoint = -1;
    changed('curve');
  };
  svg.onkeydown = (event) => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      remove.onclick();
    }
    const step = { ArrowLeft: [-2, 0], ArrowRight: [2, 0], ArrowUp: [0, 2], ArrowDown: [0, -2] }[event.key];
    if (!step || !settings.curve[curvePoint]) return;
    event.preventDefault();
    const [x, y] = settings.curve[curvePoint];
    move(curvePoint, x + step[0], y + step[1]);
  };

  refreshers.push(() => {
    if (curvePoint >= settings.curve.length) curvePoint = -1;
    const curve = curveFunction(settings.curve);
    let path = '';
    for (let x = 0; x <= 255; x += 3) path += `${path ? 'L' : 'M'}${x} ${(255 - curve(x)).toFixed(1)}`;
    line.setAttribute('d', path);
    dots.replaceChildren(...settings.curve.map(([x, y], i) => {
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', x);
      dot.setAttribute('cy', 255 - y);
      dot.setAttribute('r', 7);
      if (i === curvePoint) dot.setAttribute('class', 'selected');
      return dot;
    }));
    remove.disabled = isEnd(curvePoint);
    help.textContent = mixed.has('curve')
      ? 'Your photos have different curves. Changing this one gives it to all of them.'
      : 'Tap to add a point, then drag it.';
  });
  section('Point curve', ['curve'],
    help, svg, remove);
}

/* ---------- Color mixer ---------- */

function mixerSection() {
  let current = 'red';
  const title = element('p', { className: 'help' });
  const chips = element('div', { className: 'chips' }, ...MIX_COLORS.map(([name, hue]) => {
    const chip = element('button', { type: 'button' });
    chip.style.background = `hsl(${hue} 75% 60%)`;
    chip.setAttribute('aria-label', name);
    chip.onclick = () => {
      current = name;
      refreshPanel();
    };
    refreshers.push(() => chip.setAttribute('aria-pressed', name === current));
    return chip;
  }));
  refreshers.push(() => { title.textContent = current[0].toUpperCase() + current.slice(1); });
  section('Color mixer', Object.keys(RANGES).filter((key) => key.startsWith('mix_')), chips, title,
    ...HSL.map(([part, label]) => slider(label, [-100, 100], 1, () => `mix_${current}_${part}`)));
}

/* ---------- Color grading ---------- */

function gradingSection() {
  const wheels = element('div', { className: 'wheels' }, ...GRADES.map((name) => {
    const key = (part) => `grade_${name}_${part}`;
    const title = name[0].toUpperCase() + name.slice(1);
    const handle = element('span');
    const wheel = element('div', { className: 'wheel' }, handle);

    const pick = (event) => {
      const box = wheel.getBoundingClientRect();
      const x = ((event.clientX - box.left) / box.width) * 2 - 1;
      const y = ((event.clientY - box.top) / box.height) * 2 - 1;
      settings[key('h')] = Math.round((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
      settings[key('s')] = Math.min(100, Math.round(Math.hypot(x, y) * 100));
      changed(key('h'), key('s'));
    };
    wheel.onpointerdown = (event) => {
      if (!event.isPrimary) return;
      wheel.setPointerCapture(event.pointerId);
      pick(event);
    };
    wheel.onpointermove = (event) => {
      if (wheel.hasPointerCapture(event.pointerId)) pick(event);
    };
    refreshers.push(() => {
      const angle = (settings[key('h')] * Math.PI) / 180;
      const radius = settings[key('s')] / 2;
      handle.hidden = mixed.has(key('h')) || mixed.has(key('s'));
      handle.style.left = `${50 + Math.cos(angle) * radius}%`;
      handle.style.top = `${50 + Math.sin(angle) * radius}%`;
    });

    const boxes = HSL.map(([part, label]) => {
      const [min, max] = RANGES[key(part)];
      const input = element('input', { type: 'number', min, max, step: 1 });
      input.setAttribute('aria-label', `${title} ${label.toLowerCase()}`);
      input.oninput = () => {
        if (input.value === '') return; // still typing
        settings[key(part)] = Math.min(max, Math.max(min, Math.round(input.valueAsNumber)));
        changed(key(part));
      };
      input.placeholder = 'Mixed';
      const show = () => { input.value = mixed.has(key(part)) ? '' : settings[key(part)]; };
      input.onblur = show;
      refreshers.push(() => { if (document.activeElement !== input) show(); });
      return element('label', { title: label }, label.slice(0, 3), input);
    });
    return element('div', {}, element('p', { textContent: title }), wheel, ...boxes);
  }));
  section('Color grading', Object.keys(RANGES).filter((key) => key.startsWith('grade_')), wheels);
}

/* ---------- Presets ---------- */

function readSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_PRESET));
    return saved && typeof saved === 'object' ? saved : null;
  } catch {
    return null;
  }
}

function setUpPresets() {
  const say = (text) => { $('presetStatus').textContent = text; };
  const showSaved = () => { $('mine').disabled = !readSaved(); };
  const apply = (values, text) => {
    if (mixed.size && !confirm("Your photos have different edits. Replace them all?")) return;
    useSettings(values);
    say(text);
  };
  $('dreamcore').onclick = () => apply(DREAMCORE, 'Dreamcore preset applied.');
  $('resetAll').onclick = () => apply({}, 'All adjustments cleared.');
  $('mine').onclick = () => apply(readSaved() || {}, 'Your preset applied.');
  $('save').onclick = () => {
    if (mixed.size) {
      say('Your photos have different edits. Select the one whose look you want to save.');
      return;
    }
    if (readSaved() && !confirm('Replace your saved preset with the current settings?')) return;
    try {
      localStorage.setItem(SAVED_PRESET, JSON.stringify(settings));
      say('Preset saved in this browser.');
    } catch {
      say("This browser wouldn't save the preset.");
    }
    showSaved();
  };
  showSaved();
}

function setUpControls(callback) {
  sliderSection('Light', ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks']);
  curveSection();
  sliderSection('Color', ['temp', 'tint', 'vibrance', 'saturation']);
  mixerSection();
  gradingSection();
  sliderSection('Effects', ['texture', 'clarity', 'dehaze', 'vignette', 'glow', 'grain']);
  setUpPresets();
  onChange = callback;
}
