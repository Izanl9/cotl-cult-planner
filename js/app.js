/* ==========================================================================
   Cult of the Lamb · Base Designer
   Dibuja el mapa en rombos, coloca edificios y permite guardar/cargar.
   Datos: js/data/*.js   Textos: js/i18n.js
   ========================================================================== */
'use strict';

/* --------------------------------------------------------------------------
   1. Configuración
   -------------------------------------------------------------------------- */
const CELL     = 10;          // medio ancho de una celda, en unidades del mundo
const ZOOM_MIN = 0.4;
const ZOOM_MAX = 10;
const FLOOR    = 'Suelo';     // categoría de los caminos (capa inferior)
const DRAG_THRESHOLD = 5;     // píxeles que distinguen un clic de un arrastre

const STORAGE = { placed: 'cotl_base2', custom: 'cotl_custom', lang: 'cotl_lang' };

const CATEGORY_COLORS = {
  Seguidores: '#6b8fd6', Granja: '#7fb35a', Recursos: '#a08a6b', Culto: '#d6566b',
  Pecado: '#d99a4e', Decoración: '#a77fd1', Suelo: '#8a7f6b', Woolhaven: '#4fb0c6',
  Personalizado: '#cccccc',
};
const COLOR_BUILDABLE = '#2d6fd0';
const COLOR_BLOCKED   = '#7c7c84';

/* --------------------------------------------------------------------------
   2. Estado
   -------------------------------------------------------------------------- */
const state = {
  placed:   [],        // edificios colocados: {n, es, s, c, p, f, ic, x, y, r}
  custom:   [],        // edificios añadidos por el usuario
  selected: null,      // edificio seleccionado en el mapa
  tool:     null,      // edificio elegido en el menú (listo para colocar)
  flip:     0,         // 1 = la herramienta se coloca girada
  hover:    null,      // celda bajo el cursor
  lang:     'es',
  view:     { zoom: 1, x: 0, y: 0 },   // zoom y desplazamiento (en píxeles de pantalla)
};

const $ = (id) => document.getElementById(id);
const board = $('board');
const ctx   = board.getContext('2d');

/* --------------------------------------------------------------------------
   3. Mapa: celdas construibles y bloqueadas
   -------------------------------------------------------------------------- */
const cells = new Map();      // "x,y" -> 'B' (construible) | 'R' (bloqueada)
let worldW = 0;
let worldH = 0;

/** Convierte las filas de texto de MAP_ROWS en celdas con coordenadas (x, y). */
function parseMap() {
  const FIRST = 3;
  let maxI = FIRST, maxJ = FIRST;

  MAP_ROWS.forEach((row, k) => {
    const j = FIRST + k;
    let i = ((FIRST + j) % 2 === 1) ? FIRST : FIRST + 1;
    for (const ch of row) {
      if (ch !== '.') {
        const x = (i + j - 1) / 2;
        const y = (j - i - 1) / 2;
        cells.set(`${x},${y}`, ch);
        maxI = Math.max(maxI, i);
        maxJ = Math.max(maxJ, j);
      }
      i += 2;
    }
  });

  worldW = (maxI - FIRST + 2) * CELL;
  worldH = (maxJ - FIRST + 2) * CELL;
}

/* --------------------------------------------------------------------------
   4. Geometría: celda <-> coordenadas del mundo
   -------------------------------------------------------------------------- */

/** Vértice superior del rombo de la celda (x, y), en coordenadas del mundo. */
function project(x, y) {
  return [(x - y - 2) * CELL, (x + y - 2) * CELL];
}

/** Celda que contiene el punto (wx, wy) del mundo. */
function cellAt(wx, wy) {
  const u = wx / CELL + 2;
  const v = wy / CELL + 2;
  let i = Math.round(u);
  let j = Math.round(v);
  if (((i + j) & 1) === 0) {                 // el punto cae en un vértice: elegir vecino
    if (Math.abs(u - i) > Math.abs(v - j)) i += Math.sign(u - i) || 1;
    else                                   j += Math.sign(v - j) || 1;
  }
  return { x: (i + j - 1) / 2, y: (j - i - 1) / 2 };
}

/** ¿Cabe un objeto de tamaño `size` en (x, y)? Los suelos solo necesitan celdas construibles. */
function fits(x, y, size, ignore, isFloor) {
  for (let a = 0; a < size; a++) {
    for (let b = 0; b < size; b++) {
      if (cells.get(`${x + a},${y + b}`) !== 'B') return false;
    }
  }
  if (isFloor) return true;
  return !state.placed.some((p) =>
    p !== ignore && p.c !== FLOOR &&
    x < p.x + p.s && p.x < x + size && y < p.y + p.s && p.y < y + size);
}

const overlaps = (p, x, y, size) =>
  x < p.x + p.s && p.x < x + size && y < p.y + p.s && p.y < y + size;

/* --------------------------------------------------------------------------
   5. Iconos
   -------------------------------------------------------------------------- */
const iconCache = new Map();

/** URL del icono. `ICON_DATA` solo existe en la versión de un único archivo. */
function iconSource(item) {
  if (item.f) return (window.ICON_DATA && ICON_DATA[item.f]) || `icons/${item.f}`;
  return /^(https?:|data:|.*\.(png|svg|webp))/.test(item.ic || '') ? item.ic : null;
}

/** Devuelve la imagen ya cargada, o null (y la carga en segundo plano). */
function getIcon(item) {
  const src = iconSource(item);
  if (!src) return null;
  let img = iconCache.get(src);
  if (!img) {
    img = new Image();
    img.onload = draw;
    img.src = src;
    iconCache.set(src, img);
  }
  return img.complete && img.naturalWidth ? img : null;
}

/* --------------------------------------------------------------------------
   6. Dibujo
   -------------------------------------------------------------------------- */

/** Traza el rombo de un objeto de tamaño `size` con esquina superior en (x, y). */
function traceDiamond(c, x, y, size) {
  const corners = [[x, y], [x + size, y], [x + size, y + size], [x, y + size]].map((q) => project(...q));
  c.beginPath();
  corners.forEach((q, i) => (i ? c.lineTo(...q) : c.moveTo(...q)));
  c.closePath();
}

function drawBoard(c) {
  c.lineWidth = CELL * 0.06;
  c.strokeStyle = '#0a1830';
  cells.forEach((kind, key) => {
    const [x, y] = key.split(',').map(Number);
    traceDiamond(c, x, y, 1);
    c.fillStyle = kind === 'B' ? COLOR_BUILDABLE : COLOR_BLOCKED;
    c.fill();
    c.stroke();
  });
}

/** Los caminos rellenan el rombo con la textura sin girar. */
function drawFloor(c, item, alpha = 1) {
  traceDiamond(c, item.x, item.y, item.s);
  const img = getIcon(item);
  if (!img) {
    c.fillStyle = (CATEGORY_COLORS[item.c] || '#ccc') + '99';
    c.fill();
    return;
  }
  const half = CELL * item.s;
  const [cx, cy] = project(item.x + item.s / 2, item.y + item.s / 2);
  c.save();
  c.clip();
  c.globalAlpha = alpha;
  c.drawImage(img, cx - half, cy - half, half * 2, half * 2);
  c.restore();
}

/** Dibuja el icono (o emoji) centrado en el rombo, conservando su proporción. */
function drawIcon(c, item, alpha = 1) {
  const [cx, cy] = project(item.x + item.s / 2, item.y + item.s / 2);
  const box = CELL * item.s * 1.7;
  const img = getIcon(item);

  c.save();
  c.globalAlpha = alpha;
  c.translate(cx, cy - box * 0.08);
  if (item.r) c.scale(-1, 1);

  if (img) {
    const k = Math.min(box / img.naturalWidth, box / img.naturalHeight);
    const w = img.naturalWidth * k;
    const h = img.naturalHeight * k;
    c.drawImage(img, -w / 2, -h / 2, w, h);
  } else {
    c.font = `${box * 0.8}px serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(item.ic || '⭐', 0, 0);
  }
  c.restore();
}

function drawBuilding(c, item) {
  traceDiamond(c, item.x, item.y, item.s);
  c.fillStyle = (CATEGORY_COLORS[item.c] || '#ccc') + '55';
  c.fill();
  c.lineWidth = item === state.selected ? 2 : 0.8;
  c.strokeStyle = item === state.selected ? '#ffffff' : '#000000';
  c.stroke();
  drawIcon(c, item);
}

/** Vista previa del objeto que se va a colocar. */
function drawGhost(c) {
  const { tool, hover } = state;
  if (!tool || !hover) return;

  const x = hover.x - ((tool.s - 1) >> 1);
  const y = hover.y - ((tool.s - 1) >> 1);
  const isFloor = tool.c === FLOOR;
  const ok = fits(x, y, tool.s, null, isFloor);
  const ghost = { ...tool, x, y, r: state.flip };

  if (isFloor) drawFloor(c, ghost, 0.8);
  else drawIcon(c, ghost, 0.8);

  traceDiamond(c, x, y, tool.s);
  if (!isFloor) {
    c.fillStyle = ok ? 'rgba(120,230,120,.35)' : 'rgba(240,70,70,.4)';
    c.fill();
  }
  c.lineWidth = 2;
  c.strokeStyle = ok ? '#7be07b' : '#f04646';
  c.stroke();
}

/** Dibuja el mundo completo (mapa + objetos). Se usa en pantalla y al exportar PNG. */
function drawWorld(c, withGhost) {
  drawBoard(c);

  const depth = (p) => (p.c === FLOOR ? -1000 : 0) + p.x + p.y + p.s;
  [...state.placed].sort((a, b) => depth(a) - depth(b)).forEach((p) => {
    if (p.c === FLOOR) {
      drawFloor(c, p);
      traceDiamond(c, p.x, p.y, p.s);
      c.lineWidth = p === state.selected ? 2 : 0.5;
      c.strokeStyle = p === state.selected ? '#ffffff' : 'rgba(0,0,0,.35)';
      c.stroke();
    } else {
      drawBuilding(c, p);
    }
  });

  if (withGhost) drawGhost(c);
}

function draw() {
  const dpr = window.devicePixelRatio || 1;
  const { zoom, x, y } = state.view;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, board.width, board.height);
  ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * x, dpr * y);
  ctx.imageSmoothingQuality = 'high';
  drawWorld(ctx, true);
}

/* --------------------------------------------------------------------------
   7. Zoom y desplazamiento
   -------------------------------------------------------------------------- */

function resizeCanvas() {
  const dpr  = window.devicePixelRatio || 1;
  const rect = $('stage').getBoundingClientRect();
  board.width  = Math.max(1, Math.round(rect.width * dpr));
  board.height = Math.max(1, Math.round(rect.height * dpr));
}

function fitView() {
  const rect = $('stage').getBoundingClientRect();
  const zoom = Math.min(rect.width / worldW, rect.height / worldH) * 0.96;
  state.view = { zoom, x: (rect.width - worldW * zoom) / 2, y: (rect.height - worldH * zoom) / 2 };
  draw();
}

/** Cambia el zoom manteniendo fijo el punto de pantalla (sx, sy). */
function zoomAt(sx, sy, factor) {
  const v = state.view;
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.zoom * factor));
  const wx = (sx - v.x) / v.zoom;
  const wy = (sy - v.y) / v.zoom;
  state.view = { zoom, x: sx - wx * zoom, y: sy - wy * zoom };
  draw();
}

function zoomFromCenter(factor) {
  const rect = $('stage').getBoundingClientRect();
  zoomAt(rect.width / 2, rect.height / 2, factor);
}

/** Posición del ratón en pantalla (relativa al lienzo). */
function screenPoint(e) {
  const rect = board.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

/** Celda bajo el puntero. */
function cellUnderPointer(e) {
  const s = screenPoint(e);
  const v = state.view;
  return cellAt((s.x - v.x) / v.zoom, (s.y - v.y) / v.zoom);
}

/* --------------------------------------------------------------------------
   8. Acciones sobre el mapa
   -------------------------------------------------------------------------- */

function placeTool(cell) {
  const tool = state.tool;
  const x = cell.x - ((tool.s - 1) >> 1);
  const y = cell.y - ((tool.s - 1) >> 1);
  const isFloor = tool.c === FLOOR;
  if (!fits(x, y, tool.s, null, isFloor)) return;

  if (isFloor) {   // un camino nuevo sustituye al que hubiera debajo
    state.placed = state.placed.filter((p) => !(p.c === FLOOR && overlaps(p, x, y, tool.s)));
  }
  const item = { n: tool.n, es: tool.es, s: tool.s, c: tool.c, p: tool.p, f: tool.f, ic: tool.ic, x, y, r: state.flip };
  state.placed.push(item);
  state.selected = item;
  persist();
}

function selectAt(cell) {
  const hit = (p) => cell.x >= p.x && cell.x < p.x + p.s && cell.y >= p.y && cell.y < p.y + p.s;
  const top = [...state.placed].reverse();
  state.selected = top.find((p) => p.c !== FLOOR && hit(p)) || top.find(hit) || null;
}

function rotate() {
  if (state.tool) state.flip ^= 1;
  else if (state.selected) { state.selected.r ^= 1; persist(); }
  draw();
}

function removeSelected() {
  if (!state.selected) return;
  state.placed = state.placed.filter((p) => p !== state.selected);
  state.selected = null;
  persist();
  draw();
}

function dropTool() {
  state.tool = null;
  renderMenu();
  draw();
}

/* --------------------------------------------------------------------------
   9. Ratón, táctil y teclado
   -------------------------------------------------------------------------- */
const pointers = new Map();   // punteros activos (para pellizcar con dos dedos)
let drag = null;              // arrastre en curso
let pinchDistance = 0;

board.addEventListener('pointerdown', (e) => {
  if (e.button === 2) return;                       // el clic derecho suelta la herramienta
  board.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, screenPoint(e));

  if (pointers.size === 2) {                        // empieza un pellizco
    const [a, b] = [...pointers.values()];
    pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
    drag = null;
    return;
  }
  const s = screenPoint(e);
  drag = { button: e.button, startX: s.x, startY: s.y, viewX: state.view.x, viewY: state.view.y, moved: false };
});

board.addEventListener('pointermove', (e) => {
  const s = screenPoint(e);
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, s);

  if (pointers.size === 2) {                        // pellizco: zoom
    const [a, b] = [...pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDistance) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, dist / pinchDistance);
    pinchDistance = dist;
    return;
  }
  if (drag) {                                       // arrastre: mover la vista
    const dx = s.x - drag.startX;
    const dy = s.y - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) drag.moved = true;
    if (drag.moved) state.view = { ...state.view, x: drag.viewX + dx, y: drag.viewY + dy };
  }
  state.hover = cellUnderPointer(e);
  draw();
});

board.addEventListener('pointerup', (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchDistance = 0;
  if (!drag) return;

  const wasClick = !drag.moved && drag.button === 0;
  drag = null;
  if (!wasClick) return;

  const cell = cellUnderPointer(e);
  if (state.tool) placeTool(cell);
  else selectAt(cell);
  draw();
});

board.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); drag = null; });
board.addEventListener('pointerleave', () => { state.hover = null; draw(); });
board.addEventListener('contextmenu', (e) => { e.preventDefault(); dropTool(); });

board.addEventListener('wheel', (e) => {
  e.preventDefault();
  const s = screenPoint(e);
  zoomAt(s.x, s.y, Math.exp(-e.deltaY * 0.0015));
}, { passive: false });

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  const key = e.key.toLowerCase();
  if (key === 'r') rotate();
  else if (key === 'delete' || key === 'backspace') removeSelected();
  else if (key === 'escape') dropTool();
  else if (key === '+' || key === '=') zoomFromCenter(1.25);
  else if (key === '-') zoomFromCenter(0.8);
  else if (key === '0') fitView();
});

/* --------------------------------------------------------------------------
   10. Menú de edificios
   -------------------------------------------------------------------------- */
const allItems  = () => ITEMS.concat(state.custom);
const itemName  = (i) => (state.lang === 'es' ? (i.es || i.n) : i.n);
const sectionOf = (i) => i.sec || i.c;
const text      = (key) => TEXTS[state.lang][key];

function sectionLabel(es) {
  const s = SECTIONS.find((sec) => sec.es === es);
  return state.lang === 'es' ? es : (s ? s.en : es);
}

function renderMenu() {
  const menu   = $('menu');
  const query  = $('search').value.toLowerCase();
  const pack   = $('packFilter').value;
  const groups = new Map();

  allItems()
    .filter((i) => `${i.n} ${i.es || ''}`.toLowerCase().includes(query) && (!pack || i.p === pack))
    .forEach((i) => {
      const key = sectionOf(i);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(i);
    });

  menu.innerHTML = '';
  SECTIONS.forEach((sec) => {
    const list = groups.get(sec.es);
    if (!list) return;

    const title = document.createElement('h4');
    title.textContent = sectionLabel(sec.es);
    menu.appendChild(title);

    list.forEach((item) => {
      const button = document.createElement('button');
      button.className = 'item' + (state.tool === item ? ' active' : '');
      button.title = `${itemName(item)} (${item.s}×${item.s})`;

      const src = iconSource(item);
      button.innerHTML = (src ? `<img src="${src}" alt="">` : (item.ic || '⭐')) + `<i>${item.s}</i>`;

      button.onclick = () => {
        state.tool = state.tool === item ? null : item;
        state.flip = 0;
        state.selected = null;
        renderMenu();
        draw();
      };
      menu.appendChild(button);
    });
  });
}

/* --------------------------------------------------------------------------
   11. Idioma
   -------------------------------------------------------------------------- */
function applyLanguage() {
  document.documentElement.lang = state.lang;
  $('language').value = state.lang;

  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = text(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = text(el.dataset.i18nPlaceholder); });

  const current = $('packFilter').value;
  $('packFilter').innerHTML =
    `<option value="">${text('allPacks')}</option>` +
    Object.entries(PACK_NAMES[state.lang]).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  $('packFilter').value = current;

  renderMenu();
}

/* --------------------------------------------------------------------------
   12. Guardar, cargar y exportar
   -------------------------------------------------------------------------- */
function persist() {
  try {
    localStorage.setItem(STORAGE.placed, JSON.stringify(state.placed));
    localStorage.setItem(STORAGE.custom, JSON.stringify(state.custom));
  } catch (e) { /* el almacenamiento puede no estar disponible */ }
}

function restore() {
  try {
    state.placed = JSON.parse(localStorage.getItem(STORAGE.placed) || '[]');
    state.custom = JSON.parse(localStorage.getItem(STORAGE.custom) || '[]');
    state.lang   = localStorage.getItem(STORAGE.lang)
                || ((navigator.language || 'es').slice(0, 2) === 'es' ? 'es' : 'en');
  } catch (e) { /* se queda con los valores por defecto */ }
}

function download(href, name) {
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
}

function saveFile() {
  const data = JSON.stringify({ v: 2, placed: state.placed, custom: state.custom }, null, 1);
  download(URL.createObjectURL(new Blob([data], { type: 'application/json' })), `${text('fileName')}.json`);
}

function loadFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      state.placed   = data.placed || [];
      state.custom   = data.custom || state.custom;
      state.selected = null;
      persist();
      renderMenu();
      draw();
    } catch (e) { alert(text('badFile')); }
  };
  reader.readAsText(file);
}

function exportPng() {
  const scale = 3;
  const canvas = document.createElement('canvas');
  canvas.width  = worldW * scale;
  canvas.height = worldH * scale;
  const c = canvas.getContext('2d');
  c.fillStyle = '#120d10';
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.scale(scale, scale);
  drawWorld(c, false);
  download(canvas.toDataURL('image/png'), `${text('fileName')}.png`);
}

/* --------------------------------------------------------------------------
   13. Botones y arranque
   -------------------------------------------------------------------------- */
$('btnRotate').onclick = rotate;
$('btnRemove').onclick = removeSelected;
$('btnSave').onclick   = saveFile;
$('btnLoad').onclick   = () => $('fileInput').click();
$('btnPng').onclick    = exportPng;
$('btnClear').onclick  = () => {
  if (!confirm(text('confirmClear'))) return;
  state.placed = [];
  state.selected = null;
  persist();
  draw();
};
$('fileInput').onchange = (e) => {
  if (e.target.files[0]) loadFile(e.target.files[0]);
  e.target.value = '';
};

$('btnAddCustom').onclick = () => {
  const name = $('customName').value.trim();
  if (!name) return;
  state.custom.push({
    n: name, s: +$('customSize').value, c: 'Personalizado', sec: 'Personalizado',
    p: 'B', ic: $('customIcon').value.trim() || '⭐',
  });
  $('customName').value = '';
  persist();
  renderMenu();
};

$('search').oninput      = renderMenu;
$('packFilter').onchange = renderMenu;
$('language').onchange   = (e) => {
  state.lang = e.target.value;
  try { localStorage.setItem(STORAGE.lang, state.lang); } catch (err) { /* sin almacenamiento */ }
  applyLanguage();
};

$('zoomIn').onclick  = () => zoomFromCenter(1.25);
$('zoomOut').onclick = () => zoomFromCenter(0.8);
$('zoomFit').onclick = fitView;

new ResizeObserver(() => { resizeCanvas(); draw(); }).observe($('stage'));

parseMap();
restore();
applyLanguage();
resizeCanvas();
fitView();
