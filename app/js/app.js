/**
 * Interfaz del editor.
 * `state.edits` es el documento con todo lo que ha hecho el usuario (ver gpx_edits.js).
 * Cualquier cambio pasa por commit(), que lo apunta para deshacer, recalcula y guarda.
 */

const state = {
    fileName: '', key: null, xmlDoc: null, hasSubseconds: false,
    original: [], originalSummary: null,
    edits: null, undo: [], redo: [],
    // Derivado de original + edits:
    points: [], analysis: null, segments: [], cumM: [], times: [],
    built: {},              // con qué se calculó lo derivado, para no repetirlo
    selected: new Set(), lastSelected: null,
    colorMode: 'speed',
};

const $ = id => document.getElementById(id);
const isDesktop = window.matchMedia('(min-width: 900px)');

/** Crea un elemento; los textos se insertan siempre como texto, nunca como HTML. */
function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(c => c !== null));
    return node;
}

// ─────────────────────────────────────────────────────────────────────────────
// Formato
// ─────────────────────────────────────────────────────────────────────────────
const num = (v, digits = 1) => v.toLocaleString('es-ES', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const km = m => `${num(m / 1000, 2)} km`;
const signed = (v, digits = 1) => (v > 0 ? '+' : '') + num(v, digits);

function duration(s) {
    s = Math.round(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    if (h) return `${h} h ${String(m).padStart(2, '0')} min`;
    return m ? `${m} min ${s % 60 ? `${s % 60} s` : ''}`.trim() : `${s} s`;
}

const TYPES = { SUBIDA: '↗ Subida', BAJADA: '↘ Bajada', LLANO: '→ Llano' };

// ─────────────────────────────────────────────────────────────────────────────
// Abrir y cerrar rutas
// ─────────────────────────────────────────────────────────────────────────────
async function openTrack(raw, name) {
    let track;
    try {
        track = loadGpx(raw);
    } catch (err) {
        showNotice(`No se puede abrir ${name}. ${err.message}`);
        return;
    }
    await flushSave();

    const key = storage.keyFor(name, raw);
    const notes = [...track.warnings];
    let edits = newEdits();
    try {
        const saved = await storage.getEdits(key);
        if (saved) {
            edits = saved.edits;
            if (edits.fixes.length || edits.speeds.length) notes.push('Se han recuperado los cambios que hiciste en esta ruta.');
        } else {
            await storage.saveTrack(key, name, raw);
        }
    } catch (_) {
        notes.push('No se puede guardar en este dispositivo: descarga el GPX antes de cerrar.');
    }

    const segments = computeSegments(track.points);
    Object.assign(state, {
        fileName: name, key, xmlDoc: track.xmlDoc, hasSubseconds: track.hasSubseconds,
        original: track.points,
        originalSummary: summarize(segments, (track.points[track.points.length - 1].time - track.points[0].time) / 1000),
        edits, undo: [], redo: [], built: {},
    });
    state.selected.clear();
    state.lastSelected = null;

    $('title').textContent = name;
    document.body.dataset.loaded = 'true';
    setTab(isDesktop.matches ? 'segments' : 'map');
    showNotice(notes.join(' '));
    refresh();
    mapView.fit();
    save();
}

async function closeTrack() {
    await flushSave();
    state.key = null;
    rememberOpen(null);
    document.body.dataset.loaded = 'false';
    $('title').textContent = 'GPX Editor';
    showNotice('');
    renderRecents();
}

function showNotice(text) {
    $('notice-text').textContent = text;
    $('notice').hidden = !text;
}

async function openRecent(key) {
    const track = await storage.getTrack(key).catch(() => null);
    if (track) await openTrack(track.raw, track.name);
    else showNotice('No se encuentra la ruta guardada.');
}

async function renderRecents() {
    const items = await storage.list().catch(() => []);
    $('recents').hidden = !items.length;
    $('recents-list').replaceChildren(...items.map(item => {
        const changes = item.edits.fixes.length + item.edits.speeds.length;
        return el('li', {},
            el('button', { className: 'open', onclick: () => openRecent(item.key) }, item.name,
                el('small', {}, `${new Date(item.savedAt).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' })} · ${changes ? 'con cambios' : 'sin cambios'}`)),
            el('button', {
                className: 'btn-plain', title: 'Borrar de este dispositivo', ariaLabel: `Borrar ${item.name} de este dispositivo`,
                onclick: async () => {
                    if (!confirm(`¿Borrar "${item.name}" y sus cambios de este dispositivo?`)) return;
                    await storage.remove(item.key);
                    renderRecents();
                },
            }, '✕'));
    }));
}

// ─────────────────────────────────────────────────────────────────────────────
// Guardado automático
// ─────────────────────────────────────────────────────────────────────────────
let saveTimer = null;

function rememberOpen(key) {
    try {
        if (key) localStorage.setItem('gpx-open', key); else localStorage.removeItem('gpx-open');
    } catch (_) { /* sin almacenamiento local */ }
}

// IndexedDB no llega a escribir si la página se cierra justo después de un cambio. Por eso
// se deja antes una copia en localStorage, que es inmediata, y se recupera al volver.
const PENDING = 'gpx-pending';

function save() {
    try {
        localStorage.setItem(PENDING, JSON.stringify({ key: state.key, name: state.fileName, edits: state.edits }));
    } catch (_) { /* sin espacio o sin almacenamiento local: queda el guardado normal */ }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 300);
}

async function recoverPending() {
    try {
        const pending = JSON.parse(localStorage.getItem(PENDING));
        if (!pending) return;
        await storage.saveEdits(pending.key, pending.name, pending.edits);
        localStorage.removeItem(PENDING);
    } catch (_) { /* se queda para el próximo intento */ }
}

async function flushSave() {
    if (saveTimer === null || !state.key) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
        await storage.saveEdits(state.key, state.fileName, state.edits);
        rememberOpen(state.key);
        if (saveTimer === null) localStorage.removeItem(PENDING);
        $('save-status').textContent = `Cambios guardados en este dispositivo a las ${new Date().toLocaleTimeString('es-ES', { timeStyle: 'short' })}.`;
    } catch (_) {
        $('save-status').textContent = 'No se han podido guardar los cambios en este dispositivo. Descarga el GPX antes de cerrar.';
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Cambios, deshacer y rehacer
// ─────────────────────────────────────────────────────────────────────────────
function commit(changes) {
    showNotice('');
    state.undo.push(state.edits);
    state.redo = [];
    state.edits = { ...state.edits, ...changes };
    refresh();
    save();
}

function step(from, to) {
    if (!from.length) return;
    showNotice('');
    to.push(state.edits);
    state.edits = from.pop();
    refresh();
    save();
}
const undo = () => step(state.undo, state.redo);
const redo = () => step(state.redo, state.undo);

/** Recalcula lo que haya cambiado y vuelve a dibujar. */
function refresh() {
    const { fixes, speeds, minSegmentM, baseSpeed } = state.edits;
    const built = state.built;

    if (built.fixes !== fixes) {
        state.points = applyFixes(state.original, fixes);
        state.analysis = analyze(state.points);
        state.cumM = [0];
        state.analysis.intervals.forEach(iv => state.cumM.push(state.cumM[state.cumM.length - 1] + iv.distM));
        renderIssues();
    }
    if (built.fixes !== fixes || built.minSegmentM !== minSegmentM) {
        state.segments = computeSegments(state.points, minSegmentM, baseSpeed);
        state.selected.clear();
        state.lastSelected = null;
    } else if (built.baseSpeed !== baseSpeed) {
        state.segments.forEach(s => { s.suggestedSpeedKmh = suggestSpeedForSlope(s.slopePct, baseSpeed); });
    }
    state.built = { fixes, minSegmentM, baseSpeed };

    applySpeeds(state.segments, speeds);
    state.times = recalculateTimes(state.points, state.segments);
    state.summary = summarize(state.segments, (state.times[state.times.length - 1] - state.times[0]) / 1000);

    renderTotals();
    renderSettings();
    renderSegments();
    renderSelection();
    $('btn-undo').disabled = !state.undo.length;
    $('btn-redo').disabled = !state.redo.length;
}

// ─────────────────────────────────────────────────────────────────────────────
// Totales y comparación
// ─────────────────────────────────────────────────────────────────────────────
function renderTotals() {
    const now = state.summary, before = state.originalSummary;
    $('kpi-dist').textContent = km(now.distM);
    $('kpi-ele').textContent = `+${num(now.elePos, 0)} / −${num(now.eleNeg, 0)} m`;
    $('kpi-dur').textContent = duration(now.durationS);
    $('kpi-speed').textContent = `${num(now.avgKmh)} km/h`;

    const rows = [
        ['Distancia', s => km(s.distM)],
        ['Duración', s => duration(s.durationS)],
        ['En movimiento', s => duration(s.movingS)],
        ['Parado', s => duration(s.stoppedS)],
        ['Vel. media', s => `${num(s.avgKmh)} km/h`],
        ['Vel. en movimiento', s => `${num(s.movingKmh)} km/h`],
    ];
    $('compare').tBodies[0].replaceChildren(...rows.map(([label, format]) => {
        const a = format(before), b = format(now);
        return el('tr', {}, el('td', {}, label), el('td', {}, a), el('td', { className: a === b ? '' : 'changed' }, b));
    }));

    const edited = state.segments.filter(s => s.customSpeedKmh !== null).length;
    const fixes = state.edits.fixes.length;
    $('compare-edits').textContent = edited || fixes
        ? `${edited} ${edited === 1 ? 'tramo' : 'tramos'} con velocidad editada y ${fixes} ${fixes === 1 ? 'corrección' : 'correcciones'}.`
        : 'Sin cambios: el GPX se descargará con las mismas horas.';
    $('btn-reset').disabled = !edited && !fixes;
}

function renderSettings() {
    $('slider-base').value = state.edits.baseSpeed;
    $('label-base').textContent = `${num(state.edits.baseSpeed)} km/h`;
    $('slider-min').value = state.edits.minSegmentM;
    $('label-min').textContent = `${state.edits.minSegmentM} m`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Tramos y selección
// ─────────────────────────────────────────────────────────────────────────────
function renderSegments() {
    $('segments-list').replaceChildren(...state.segments.map(seg => {
        const edited = seg.customSpeedKmh !== null;
        const checkbox = el('input', { type: 'checkbox', ariaLabel: `Añadir el tramo ${seg.num + 1} a la selección` });
        checkbox.addEventListener('click', e => select(seg.num, { toggle: !e.shiftKey, range: e.shiftKey }));
        const li = el('li', { className: 'segment' },
            el('label', {}, checkbox),
            el('button', { onclick: e => select(seg.num, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey }) },
                el('span', {},
                    el('strong', {}, `${seg.num + 1} `), el('span', { className: seg.tipo }, TYPES[seg.tipo]),
                    el('small', {}, `${km(seg.distM)} · ${signed(seg.slopePct)} % · ${signed(seg.deltaEle, 0)} m`),
                    seg.stoppedS >= STOP_MIN_S ? el('small', {}, `Parado ${duration(seg.stoppedS)}`) : null),
                el('span', { className: `speed${edited ? ' edited' : ''}` }, `${num(currentSpeed(seg))} km/h`,
                    edited ? el('small', {}, `antes ${num(seg.speedKmh)}${seg.mixed ? ' · varias' : ''}`) : null)));
        li.dataset.num = seg.num;
        return li;
    }));
}

function select(n, { toggle = false, range = false } = {}) {
    if (range && state.lastSelected !== null) {
        const [a, b] = [state.lastSelected, n].sort((x, y) => x - y);
        for (let i = a; i <= b; i++) state.selected.add(i);
    } else if (toggle) {
        if (!state.selected.delete(n)) state.selected.add(n);
    } else {
        const only = state.selected.size === 1 && state.selected.has(n);
        state.selected.clear();
        if (!only) state.selected.add(n);
    }
    state.lastSelected = n;
    renderSelection(true);
}

function selectWhere(test) {
    state.selected = new Set(state.segments.filter(test).map(s => s.num));
    state.lastSelected = null;
    renderSelection();
}

const selectedSegments = () => state.segments.filter(s => state.selected.has(s.num));

/** Refleja la selección en la lista, el mapa, el perfil y la barra de edición. */
function renderSelection(scroll = false) {
    for (const li of $('segments-list').children) {
        const on = state.selected.has(Number(li.dataset.num));
        li.classList.toggle('selected', on);
        li.querySelector('input').checked = on;
    }
    mapView.draw();
    profile.draw();

    const segs = selectedSegments();
    $('edit-bar').hidden = !segs.length;
    // Después de mostrar la barra, que reduce el espacio de la lista.
    if (scroll) scrollToSelected();
    if (!segs.length) return;
    const dist = segs.reduce((a, s) => a + s.distM, 0);
    $('edit-title').textContent = segs.length === 1
        ? `Tramo ${segs[0].num + 1} · ${km(dist)} · sugerida ${num(segs[0].suggestedSpeedKmh)} km/h`
        : `${segs.length} tramos · ${km(dist)}`;
    const speeds = new Set(segs.map(s => currentSpeed(s).toFixed(1)));
    $('edit-speed').value = speeds.size === 1 ? [...speeds][0] : '';
    $('edit-speed').placeholder = speeds.size === 1 ? '' : 'varias';
}

function scrollToSelected() {
    if (state.selected.has(state.lastSelected)) {
        $('segments-list').children[state.lastSelected].scrollIntoView({ block: 'nearest' });
    }
}

/** speedOf(tramo) devuelve la velocidad nueva, o null para volver a la original. */
function editSelected(speedOf) {
    const ranges = selectedSegments().filter(s => s.movingM > 0).map(s => {
        const kmh = speedOf(s);
        return {
            from: state.points[s.startIdx].id,
            to: state.points[s.endIdx].id,
            kmh: kmh === null ? null : Math.max(1, Math.min(100, kmh)),
        };
    });
    if (!ranges.length) return showNotice('En lo seleccionado no hay movimiento: no se puede cambiar su velocidad.');
    commit({ speeds: setSpeeds(state.edits.speeds, ranges) });
}

// ─────────────────────────────────────────────────────────────────────────────
// Problemas
// ─────────────────────────────────────────────────────────────────────────────
const ISSUE_KINDS = [
    ['salto_gps', 'Saltos del GPS', 'El GPS se desplaza a una velocidad imposible.'],
    ['hora_desordenada', 'Horas desordenadas', 'Hay puntos con una hora anterior a la del punto previo.'],
    ['hora_repetida', 'Horas repetidas', 'Hay puntos seguidos con la misma hora.'],
    ['sin_hora', 'Puntos sin hora', 'Faltan horas: se estiman con los puntos vecinos.'],
    ['parada', 'Paradas', 'Se conservan tal cual, salvo que las cambies. Al cambiarlas se quitan los puntos grabados mientras estabas parado.'],
];
const MAX_ISSUES_SHOWN = 30;

function renderIssues() {
    const { issues } = state.analysis;
    const errors = issues.filter(x => x.type !== 'parada').length;
    $('issues-badge').hidden = !errors;
    $('issues-badge').textContent = errors;

    const cards = ISSUE_KINDS.map(([type, title, help]) => {
        const found = issues.filter(x => x.type === type);
        if (!found.length) return null;
        const list = el('ul', { className: 'issue-list' }, ...found.slice(0, MAX_ISSUES_SHOWN).map(issueItem));
        return el('div', { className: 'card' },
            el('h2', {}, `${title} (${found.length})`),
            el('p', { className: 'muted' }, help),
            type !== 'parada'
                ? el('button', { className: 'btn btn-accent wide', onclick: () => correctAll(type) }, found.length === 1 ? 'Corregir' : 'Corregir todos')
                : null,
            list,
            found.length > MAX_ISSUES_SHOWN ? el('p', { className: 'muted' }, `Y ${found.length - MAX_ISSUES_SHOWN} más.`) : null);
    }).filter(Boolean);

    $('panel-issues').replaceChildren(...(cards.length ? cards
        : [el('div', { className: 'card' }, el('p', {}, 'No se han detectado problemas en esta grabación.'))]));
}

function issueItem(issue) {
    const proposal = proposeFix(state.analysis, issue);
    const apply = fix => commit({ fixes: state.edits.fixes.concat(fix) });
    const where = `km ${num(state.cumM[issue.startIdx] / 1000, 2)}`;
    const row = el('div', { className: 'issue-row' });

    if (issue.type === 'parada') {
        row.classList.add('stop');
        const minutes = el('input', { type: 'number', min: 0, max: 1440, step: 0.5, value: (issue.durationS / 60).toFixed(1), ariaLabel: 'Minutos de parada' });
        row.append(
            el('button', { className: 'btn-plain', onclick: () => showOnMap(issue) }, `${where} · ${duration(issue.durationS)}`),
            minutes, el('span', { className: 'unit' }, 'min'),
            el('button', {
                className: 'btn',
                onclick: () => {
                    const value = parseFloat(minutes.value);
                    if (value >= 0 && value <= 1440) apply(stopFix(state.analysis, issue, value * 60000));
                    else showNotice('Escribe los minutos de parada, entre 0 y 1440.');
                },
            }, 'Cambiar'),
            el('button', { className: 'btn', onclick: () => apply(proposal.fix) }, 'Quitar'));
        return el('li', {}, row);
    }

    row.append(
        el('button', { className: 'btn-plain', onclick: () => showOnMap(issue) }, `${where} · ver en el mapa`),
        proposal ? el('button', { className: 'btn', onclick: () => apply(proposal.fix) }, 'Corregir') : '');
    return el('li', {}, row, el('small', {}, proposal ? proposal.text : 'No hay una corrección automática segura.'));
}

function correctAll(type) {
    const fixes = fixAll(state.original, state.edits.fixes, type);
    if (fixes === state.edits.fixes) return showNotice('No hay una corrección automática segura para estos problemas.');
    commit({ fixes });
    const left = state.analysis.issues.filter(x => x.type === type).length;
    showNotice(left ? `Corregidos. Quedan ${left} sin una corrección automática segura.` : 'Corregidos. Puedes deshacerlo con ↶.');
}

function showOnMap(issue) {
    if (!isDesktop.matches) setTab('map');
    mapView.focus(issue);
}

// ─────────────────────────────────────────────────────────────────────────────
// Mapa
// ─────────────────────────────────────────────────────────────────────────────
function segmentColor(seg) {
    if (state.colorMode === 'speed') {
        const v = currentSpeed(seg);
        return v < 12 ? '#3b82f6' : v < 18 ? '#10b981' : v < 26 ? '#f59e0b' : '#ef4444';
    }
    if (seg.tipo === 'SUBIDA') return seg.slopePct > 6 ? '#ef4444' : '#f97316';
    return seg.tipo === 'BAJADA' ? '#10b981' : '#f59e0b';
}

const ignUrl = (service, layer) => `https://www.ign.es/wmts/${service}?service=WMTS&request=GetTile&version=1.0.0&layer=${layer}` +
    '&style=default&format=image/jpeg&tilematrixset=GoogleMapsCompatible&tilematrix={z}&tilerow={y}&tilecol={x}';

// Si se añade un servidor, hay que permitirlo también en la Content-Security-Policy de index.html.
const BASE_MAPS = {
    'OpenStreetMap': {
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        attribution: '© <a href="https://www.openstreetmap.org/copyright">Colaboradores de OpenStreetMap</a>',
    },
    'Topográfico IGN (España)': {
        url: ignUrl('mapa-raster', 'MTN'),
        attribution: 'CC BY 4.0 <a href="https://www.ign.es/">ign.es</a>',
    },
    'Foto aérea IGN (España)': {
        url: ignUrl('pnoa-ma', 'OI.OrthoimageCoverage'),
        attribution: 'PNOA CC BY 4.0 <a href="https://www.scne.es/">scne.es</a>',
    },
};

const mapView = {
    map: null, routes: null, focusLayer: null, cursor: null,

    init() {
        if (typeof L === 'undefined') {
            $('map').textContent = 'No se ha podido cargar el mapa. El resto del editor funciona.';
            return;
        }
        this.map = L.map('map', { zoomControl: false, renderer: L.canvas({ tolerance: 8, padding: 0.5 }) }).setView([40.4, -3.7], 6);
        L.control.zoom({ position: 'bottomright' }).addTo(this.map);
        const layers = Object.fromEntries(Object.entries(BASE_MAPS).map(([name, m]) => [name, L.tileLayer(m.url, { maxZoom: 19, attribution: m.attribution })]));
        let chosen = null;
        try { chosen = localStorage.getItem('gpx-map'); } catch (_) { /* sin almacenamiento local */ }
        (layers[chosen] || Object.values(layers)[0]).addTo(this.map);
        L.control.layers(layers, null, { position: 'topleft' }).addTo(this.map);
        this.map.on('baselayerchange', e => {
            try { localStorage.setItem('gpx-map', e.name); } catch (_) { /* sin almacenamiento local */ }
        });
        this.routes = L.layerGroup().addTo(this.map);
        this.focusLayer = L.layerGroup().addTo(this.map);
        new ResizeObserver(() => this.map.invalidateSize()).observe($('map'));
    },

    /** Coordenadas de un trozo, separadas donde se cortó la grabación. */
    lines(from, to) {
        const lines = [[]];
        for (let k = from; k <= to; k++) {
            const p = state.points[k];
            if (k > from && p.newTrackSegment) lines.push([]);
            lines[lines.length - 1].push([p.lat, p.lon]);
        }
        return lines;
    },

    draw() {
        if (!this.map) return;
        this.routes.clearLayers();
        this.focusLayer.clearLayers();
        const add = layer => layer.addTo(this.routes);
        selectedSegments().forEach(s => add(L.polyline(this.lines(s.startIdx, s.endIdx), { color: '#111827', weight: 13, interactive: false })));
        selectedSegments().forEach(s => add(L.polyline(this.lines(s.startIdx, s.endIdx), { color: '#ffffff', weight: 9, interactive: false })));
        state.segments.forEach(s => {
            add(L.polyline(this.lines(s.startIdx, s.endIdx), { color: segmentColor(s), weight: 5 }))
                .on('click', e => select(s.num, { toggle: e.originalEvent.ctrlKey || e.originalEvent.metaKey, range: e.originalEvent.shiftKey }));
        });
        const dot = (p, fillColor, label) => add(L.circleMarker([p.lat, p.lon], { radius: 7, fillColor, color: '#fff', weight: 2, fillOpacity: 1 }).bindTooltip(label));
        dot(state.points[0], '#00e5a3', 'Inicio');
        dot(state.points[state.points.length - 1], '#ef4444', 'Fin');
    },

    fit() {
        if (!this.map) return;
        this.map.invalidateSize();
        this.map.fitBounds(L.latLngBounds(state.points.map(p => [p.lat, p.lon])), { padding: [30, 30], animate: false });
    },

    focus(issue) {
        if (!this.map) return;
        this.map.invalidateSize();
        const lines = this.lines(issue.startIdx, issue.endIdx);
        this.focusLayer.clearLayers();
        L.polyline(lines, { color: '#d946ef', weight: 6, interactive: false }).addTo(this.focusLayer);
        L.circleMarker(lines[0][0], { radius: 14, color: '#d946ef', weight: 3, fill: false, interactive: false }).addTo(this.focusLayer);
        this.map.fitBounds(L.latLngBounds(lines.flat()), { padding: [40, 40], maxZoom: 17, animate: false });
    },

    /** Marca en el mapa el punto que se señala en el perfil. */
    point(p) {
        if (!this.map) return;
        if (this.cursor) this.cursor.remove();
        this.cursor = p ? L.circleMarker([p.lat, p.lon], { radius: 6, color: '#111827', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(this.map) : null;
    },
};

// ─────────────────────────────────────────────────────────────────────────────
// Perfil: altitud, velocidad original y velocidad nueva
// ─────────────────────────────────────────────────────────────────────────────
const profile = {
    pad: { left: 40, right: 34, top: 8, bottom: 18 },
    hover: null,

    init() {
        const canvas = $('profile');
        new ResizeObserver(() => this.draw()).observe(canvas);
        canvas.addEventListener('pointermove', e => this.setHover(this.indexAt(e)));
        canvas.addEventListener('pointerleave', () => this.setHover(null));
        canvas.addEventListener('click', e => {
            const k = this.indexAt(e);
            const seg = k === null ? null : this.segmentAt(k);
            if (seg) select(seg.num, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });
        });
    },

    segmentAt(k) { return state.segments.find(s => k >= s.startIdx && k <= s.endIdx); },

    /** Punto de la ruta bajo el puntero. */
    indexAt(e) {
        const box = $('profile').getBoundingClientRect();
        const f = (e.clientX - box.left - this.pad.left) / (box.width - this.pad.left - this.pad.right);
        if (!state.key || f < 0 || f > 1) return null;
        const target = f * state.cumM[state.cumM.length - 1];
        let lo = 0, hi = state.cumM.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (state.cumM[mid] < target) lo = mid + 1; else hi = mid;
        }
        return lo;
    },

    setHover(k) {
        if (k === this.hover) return;
        this.hover = k;
        const p = k === null ? null : state.points[k];
        const seg = p && this.segmentAt(k);
        $('profile-readout').textContent = seg
            ? `Tramo ${seg.num + 1} · km ${num(state.cumM[k] / 1000, 2)} · ${num(p.ele, 0)} m · ${signed(seg.slopePct)} % · ${num(currentSpeed(seg))} km/h`
            : '';
        mapView.point(p);
        this.draw();
    },

    draw() {
        const canvas = $('profile');
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!state.key || !state.segments.length || !w || !h) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);

        const { left, right, top, bottom } = this.pad;
        const plotW = w - left - right, plotH = h - top - bottom, base = top + plotH;
        const total = state.cumM[state.cumM.length - 1] || 1;
        let min = Infinity, max = -Infinity;
        for (const p of state.points) { min = Math.min(min, p.ele); max = Math.max(max, p.ele); }
        const x = m => left + (m / total) * plotW;
        const y = ele => base - ((ele - min) / (max - min || 1)) * plotH;
        const vMax = Math.max(10, ...state.segments.map(s => Math.max(s.speedKmh, currentSpeed(s)))) * 1.05;
        const yv = v => base - (v / vMax) * plotH;

        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        selectedSegments().forEach(s => {
            const x0 = x(state.cumM[s.startIdx]);
            ctx.fillRect(x0, top, Math.max(2, x(state.cumM[s.endIdx]) - x0), plotH);
        });

        ctx.beginPath();
        state.points.forEach((p, k) => ctx.lineTo(x(state.cumM[k]), y(p.ele)));
        ctx.strokeStyle = '#8b93a7';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.lineTo(x(total), base);
        ctx.lineTo(left, base);
        ctx.fillStyle = 'rgba(139,147,167,0.22)';
        ctx.fill();

        const steps = (speedOf, color, dash) => {
            ctx.beginPath();
            state.segments.forEach(s => {
                ctx.lineTo(x(state.cumM[s.startIdx]), yv(speedOf(s)));
                ctx.lineTo(x(state.cumM[s.endIdx]), yv(speedOf(s)));
            });
            ctx.setLineDash(dash);
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.setLineDash([]);
        };
        if (state.segments.some(s => s.customSpeedKmh !== null)) steps(currentSpeed, '#00e5a3', []);
        steps(s => s.speedKmh, '#60a5fa', [4, 3]);

        ctx.fillStyle = '#a3aab8';
        ctx.font = '11px system-ui';
        ctx.fillText(`${num(max, 0)} m`, 2, top + 9);
        ctx.fillText(`${num(min, 0)} m`, 2, base);
        ctx.fillText('0', left, h - 4);
        ctx.textAlign = 'right';
        ctx.fillText(km(total), w - right, h - 4);
        ctx.textAlign = 'left';
        ctx.fillText(num(vMax, 0), w - right + 4, top + 9);
        ctx.fillText('km/h', w - right + 4, top + 22);

        if (this.hover !== null && this.hover < state.points.length) {
            const hx = x(state.cumM[this.hover]);
            ctx.beginPath();
            ctx.moveTo(hx, top);
            ctx.lineTo(hx, base);
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = 1;
            ctx.stroke();
        }
    },
};

// ─────────────────────────────────────────────────────────────────────────────
// Descargas
// ─────────────────────────────────────────────────────────────────────────────
function buildGpx() {
    const kept = new Set(state.points.map(p => p.id));
    return generateGpxString(state.xmlDoc, state.points, state.times, state.hasSubseconds, state.original.filter(p => !kept.has(p.id)));
}

// Presente solo dentro de la app de Android (ver android/).
const androidApp = window.AndroidApp;

const outputName = suffix => state.fileName.replace(/\.(gpx|txt)$/i, '') + suffix;

function download(content, type, suffix) {
    if (androidApp) {
        androidApp.save(outputName(suffix), type, content);
        return;
    }
    const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
    const a = el('a', { href: url, download: outputName(suffix) });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ─────────────────────────────────────────────────────────────────────────────
// Arranque
// ─────────────────────────────────────────────────────────────────────────────
// La app de Android la llama cuando otra app le envía un GPX. Devuelve si había alguno.
async function openIncoming() {
    const received = androidApp && androidApp.takeFile();
    if (!received) return false;
    const file = JSON.parse(received);
    if (file.error) showNotice(`No se puede abrir el archivo recibido: ${file.error}.`);
    else await openTrack(file.text, file.name);
    return !file.error;
}

// Botón Atrás de Android. Devuelve false si no queda nada que deshacer en pantalla.
function goBack() {
    if (!state.key) return false;
    if (state.selected.size) selectWhere(() => false);
    else if (!isDesktop.matches && document.body.dataset.tab !== 'map') setTab('map');
    else return false;
    return true;
}

function setTab(tab) {
    document.body.dataset.tab = tab;
    document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    if (tab === 'segments') scrollToSelected();
}

function initEvents() {
    const pick = () => $('file-input').click();
    $('btn-open').onclick = pick;
    $('btn-empty-open').onclick = pick;
    $('btn-demo').onclick = () => openTrack(demoGpx(), 'ejemplo.gpx');
    $('file-input').onchange = async e => {
        const file = e.target.files[0];
        e.target.value = ''; // permite volver a abrir el mismo archivo
        if (file) openTrack(await file.text(), file.name);
    };
    document.addEventListener('dragover', e => e.preventDefault());
    document.addEventListener('drop', async e => {
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        if (file) openTrack(await file.text(), file.name);
    });

    $('notice-close').onclick = () => showNotice('');
    $('btn-undo').onclick = undo;
    $('btn-redo').onclick = redo;
    document.addEventListener('keydown', e => {
        if (!state.key || !(e.ctrlKey || e.metaKey) || e.target.type === 'number') return;
        const k = e.key.toLowerCase();
        if (k === 'z' || k === 'y') {
            e.preventDefault();
            if (k === 'y' || e.shiftKey) redo(); else undo();
        }
    });

    document.querySelectorAll('nav button').forEach(b => { b.onclick = () => setTab(b.dataset.tab); });
    isDesktop.addEventListener('change', () => { if (isDesktop.matches && document.body.dataset.tab === 'map') setTab('segments'); });

    document.querySelectorAll('#color-mode button').forEach(b => {
        b.onclick = () => {
            state.colorMode = b.dataset.mode;
            document.querySelectorAll('#color-mode button').forEach(o => o.classList.toggle('active', o === b));
            mapView.draw();
        };
    });

    document.querySelectorAll('#select-chips button').forEach(b => {
        const kind = b.dataset.select;
        b.onclick = () => selectWhere(s => kind === 'all' || s.tipo === kind || (kind === 'edited' && s.customSpeedKmh !== null));
    });

    $('edit-bar').onsubmit = e => {
        e.preventDefault();
        const kmh = parseFloat($('edit-speed').value);
        if (kmh > 0) editSelected(() => kmh);
    };
    $('btn-suggest').onclick = () => editSelected(s => s.suggestedSpeedKmh);
    $('btn-slower').onclick = () => editSelected(s => currentSpeed(s) * 0.95);
    $('btn-faster').onclick = () => editSelected(s => currentSpeed(s) * 1.05);
    $('btn-original').onclick = () => editSelected(() => null);
    $('btn-unselect').onclick = () => selectWhere(() => false);

    $('slider-base').oninput = e => { $('label-base').textContent = `${num(parseFloat(e.target.value))} km/h`; };
    $('slider-base').onchange = e => commit({ baseSpeed: parseFloat(e.target.value) });
    $('slider-min').oninput = e => { $('label-min').textContent = `${e.target.value} m`; };
    $('slider-min').onchange = e => commit({ minSegmentM: parseInt(e.target.value, 10) });

    $('btn-download-gpx').onclick = () => download(buildGpx(), 'application/gpx+xml', '_editado.gpx');
    $('btn-download-csv').onclick = () => download('\ufeff' + exportCsvString(state.segments), 'text/csv', '_analisis.csv');
    $('btn-share').hidden = !androidApp;
    $('btn-share').onclick = () => androidApp.share(outputName('_editado.gpx'), 'application/gpx+xml', buildGpx());
    $('btn-reset').onclick = () => commit({ fixes: [], speeds: [] });
    $('btn-close').onclick = closeTrack;

    window.addEventListener('pagehide', flushSave);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
}

async function start() {
    if (!androidApp && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
    mapView.init();
    profile.init();
    initEvents();
    await recoverPending();
    if (await openIncoming()) return;
    let last = null;
    try { last = localStorage.getItem('gpx-open'); } catch (_) { /* sin almacenamiento local */ }
    if (last && await storage.getTrack(last).catch(() => null)) await openRecent(last);
    else renderRecents();
}

start();
