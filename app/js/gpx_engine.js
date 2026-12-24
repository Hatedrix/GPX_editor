/**
 * Motor GPX v2
 * ============
 * Regla principal: lo que no se edita no cambia. Los tiempos originales se conservan
 * tal cual y, en un tramo editado, solo cambia el tiempo en movimiento (las paradas no).
 *
 * No depende de la interfaz. Solo necesita DOMParser y XMLSerializer del navegador.
 */

const EARTH_RADIUS_M = 6371000;
const DEFAULT_BASE_FLAT_KMH = 20.0;
const DEFAULT_MIN_SEGMENT_M = 200;

// Una parada: al menos STOP_MIN_S segundos sin salir de un radio de STOP_RADIUS_M metros,
// o un único intervalo así de largo a menos de STOP_MAX_KMH.
const STOP_RADIUS_M = 8;
const STOP_MIN_S = 20;
const STOP_MAX_KMH = 1.0;

// Salto del GPS: desplazamiento de más de JUMP_MIN_M metros a una velocidad imposible.
const JUMP_MIN_M = 30;
const JUMP_KMH = 90;

const SMOOTH_STEP_M = 10;
const SMOOTH_HALF_WINDOW_M = 40;

const SLOPE_FLAT_PCT = 1.5;
const SLOPE_SPLIT_PCT = 3;      // diferencia de pendiente que justifica separar dos tramos
const MAX_SEGMENT_FACTOR = 10;  // longitud máxima = longitud mínima × este factor

const GPX_NS = 'http://www.topografix.com/GPX/1/1';
const KNOWN_PREFIXES = {
    xsi: 'http://www.w3.org/2001/XMLSchema-instance',
    gpxtpx: 'http://www.garmin.com/xmlschemas/TrackPointExtension/v1',
    gpxx: 'http://www.garmin.com/xmlschemas/GpxExtensions/v3',
};

// ─────────────────────────────────────────────────────────────────────────────
// Geometría
// ─────────────────────────────────────────────────────────────────────────────
function haversine(lat1, lon1, lat2, lon2) {
    const toRad = deg => (deg * Math.PI) / 180.0;
    const dphi = toRad(lat2 - lat1);
    const dlam = toRad(lon2 - lon1);
    const a =
        Math.sin(dphi / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dlam / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

function pointDistance(a, b) {
    return haversine(a.lat, a.lon, b.lat, b.lon);
}

// ─────────────────────────────────────────────────────────────────────────────
// Tiempos
// ─────────────────────────────────────────────────────────────────────────────
/** Lee una hora ISO 8601. Sin zona horaria se interpreta como UTC, que es lo que manda GPX. */
function parseTime(text) {
    let s = text.trim();
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) s += 'Z';
    const date = new Date(s);
    if (isNaN(date.getTime())) throw new Error(`Formato de tiempo no reconocido: ${text}`);
    return { date, hasSubseconds: s.includes('.') };
}

function formatTime(d, hasSubseconds = false) {
    const iso = d.toISOString();
    return hasSubseconds || d.getUTCMilliseconds() !== 0 ? iso : iso.replace(/\.\d{3}Z$/, 'Z');
}

// ─────────────────────────────────────────────────────────────────────────────
// Lectura y reparación
// ─────────────────────────────────────────────────────────────────────────────
function parseXml(text) {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    return doc.getElementsByTagName('parsererror').length ? null : doc;
}

function escapeXml(s) {
    return s.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/gi, '&amp;').replace(/</g, '&lt;');
}

function childByName(node, name) {
    for (let el = node.firstElementChild; el; el = el.nextElementSibling) {
        if (el.localName.toLowerCase() === name) return el;
    }
    return null;
}

/** Rehace un GPX dañado a partir de los <trkpt> completos que contiene. */
function repairGpx(text) {
    const pointRe = /<trkpt\b[^>]*\/>|<trkpt\b[^>]*>(?:(?!<trkpt\b)[\s\S])*?<\/trkpt\s*>/gi;
    const found = (text.match(/<trkpt\b/gi) || []).length;

    const rootMatch = text.match(/<gpx\b([^>]*)>/i);
    let rootAttrs = rootMatch ? rootMatch[1] : '';
    if (!parseXml(`<gpx${rootAttrs}/>`)) rootAttrs = '';
    if (!/\sxmlns\s*=/.test(rootAttrs)) rootAttrs += ` xmlns="${GPX_NS}"`;
    if (!/\sversion\s*=/.test(rootAttrs)) rootAttrs += ' version="1.1"';
    if (!/\screator\s*=/.test(rootAttrs)) rootAttrs += ' creator="GPX Editor"';
    for (const [prefix, uri] of Object.entries(KNOWN_PREFIXES)) {
        if (!new RegExp(`\\sxmlns:${prefix}\\s*=`).test(rootAttrs)) rootAttrs += ` xmlns:${prefix}="${uri}"`;
    }

    const trkStart = text.search(/<trk\b(?!pt|seg)/i);
    const header = trkStart >= 0 ? text.slice(trkStart, text.search(/<trkpt\b/i)) : '';
    const nameMatch = header.match(/<name>([\s\S]*?)<\/name>/i);
    const typeMatch = header.match(/<type>([\s\S]*?)<\/type>/i);

    const build = groups =>
        `<gpx${rootAttrs}><trk>` +
        `<name>${escapeXml(nameMatch ? nameMatch[1].trim() : 'Ruta recuperada')}</name>` +
        (typeMatch ? `<type>${escapeXml(typeMatch[1].trim())}</type>` : '') +
        groups.map(g => `<trkseg>\n${g.join('\n')}\n</trkseg>`).join('\n') +
        '</trk></gpx>';

    let groups = text.split(/<trkseg\b[^>]*>/i).map(part => part.match(pointRe) || []).filter(g => g.length);
    let doc = groups.length ? parseXml(build(groups)) : null;
    if (groups.length && !doc) {
        // Algún punto sigue siendo ilegible: se descartan solo esos.
        groups = groups.map(g => g.filter(p => parseXml(`<gpx${rootAttrs}>${p}</gpx>`))).filter(g => g.length);
        doc = groups.length ? parseXml(build(groups)) : null;
    }
    if (!doc) return null;

    const recovered = groups.reduce((n, g) => n + g.length, 0);
    return { doc, recovered, lost: found - recovered };
}

/**
 * Lee un GPX (o una lista suelta de <trkpt>).
 * Devuelve también `warnings`: textos para explicar al usuario lo que se ha reparado.
 */
function loadGpx(rawText) {
    const text = rawText.trim();
    const warnings = [];
    if (!text) throw new Error('El archivo está vacío.');

    const isBare = /^<trkpt[\s>]/i.test(text);
    let xmlDoc = isBare
        ? parseXml(`<gpx version="1.1" creator="GPX Editor" xmlns="${GPX_NS}"><trk><name>Ruta editada</name><trkseg>\n${text}\n</trkseg></trk></gpx>`)
        : parseXml(text);

    if (!xmlDoc) {
        const repaired = repairGpx(text);
        if (!repaired) throw new Error('El archivo está dañado y no contiene puntos que se puedan recuperar.');
        xmlDoc = repaired.doc;
        warnings.push(
            `El archivo estaba dañado y se ha reparado: ${repaired.recovered} puntos recuperados` +
            (repaired.lost ? `, ${repaired.lost} perdidos.` : ', ninguno perdido.')
        );
    }

    const nodes = Array.from(xmlDoc.getElementsByTagNameNS('*', 'trkpt'));
    if (nodes.length === 0) {
        const planned = xmlDoc.getElementsByTagNameNS('*', 'rtept').length > 0;
        throw new Error(planned
            ? 'El archivo contiene una ruta planificada (<rtept>), no una grabación.'
            : 'El archivo no contiene puntos de grabación (<trkpt>).');
    }

    const points = [];
    let hasSubseconds = false;
    let discarded = 0;

    for (const [nodeIdx, node] of nodes.entries()) {
        const lat = parseFloat(node.getAttribute('lat'));
        const lon = parseFloat(node.getAttribute('lon'));
        if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) { discarded++; continue; }

        const eleEl = childByName(node, 'ele');
        const timeEl = childByName(node, 'time');
        const ele = eleEl ? parseFloat(eleEl.textContent) : NaN;

        let time = null;
        if (timeEl) {
            try {
                const parsed = parseTime(timeEl.textContent);
                time = parsed.date;
                hasSubseconds = hasSubseconds || parsed.hasSubseconds;
            } catch (_) { /* queda como punto sin hora */ }
        }

        points.push({
            id: points.length, // identifica al punto aunque se quiten otros al corregir
            nodeIdx,
            lat, lon,
            ele: isNaN(ele) ? null : ele,
            time,
            timeMissing: time === null,
            newTrackSegment: points.length > 0 && points[points.length - 1].node.parentNode !== node.parentNode,
            node,
        });
    }

    if (discarded) warnings.push(`${discarded} puntos sin coordenadas válidas no se tienen en cuenta.`);
    if (points.length < 2) throw new Error('El archivo tiene menos de dos puntos válidos.');
    if (points.every(p => p.timeMissing)) {
        throw new Error('Los puntos no tienen hora: parece una ruta planificada, no una grabación.');
    }

    if (points.every(p => p.ele === null)) warnings.push('El archivo no tiene altitud: no se pueden calcular pendientes.');
    fillGaps(points, p => p.ele, (p, v) => { p.ele = v; }, 0);
    fillGaps(points, p => (p.time ? p.time.getTime() : null), (p, v) => { p.time = new Date(Math.round(v)); }, 0);
    points.forEach(p => { p.originalMs = p.time.getTime(); });

    return { xmlDoc, points, hasSubseconds, isBare, warnings };
}

/** Rellena los valores nulos interpolando entre los vecinos conocidos. */
function fillGaps(points, get, set, fallback) {
    let last = -1;
    for (let i = 0; i <= points.length; i++) {
        if (i < points.length && get(points[i]) === null) continue;
        const before = last >= 0 ? get(points[last]) : null;
        const after = i < points.length ? get(points[i]) : null;
        for (let k = last + 1; k < i; k++) {
            if (before !== null && after !== null) set(points[k], before + ((after - before) * (k - last)) / (i - last));
            else set(points[k], before !== null ? before : after !== null ? after : fallback);
        }
        last = i;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Análisis de la grabación
// ─────────────────────────────────────────────────────────────────────────────
/** Intervalos entre puntos consecutivos: el k va del punto k al k+1. */
function computeIntervals(points) {
    const intervals = [];
    for (let k = 0; k < points.length - 1; k++) {
        const gap = points[k + 1].newTrackSegment;
        intervals.push({
            id: points[k].id,
            distM: gap ? 0 : pointDistance(points[k], points[k + 1]),
            ms: points[k + 1].time - points[k].time,
            fixed: gap, // su duración no cambia al editar (parada o corte de la grabación)
        });
    }
    return intervals;
}

function detectStops(points, intervals) {
    const stops = [];
    const add = (startIdx, endIdx) => {
        const last = stops[stops.length - 1];
        if (last && startIdx <= last.endIdx) last.endIdx = Math.max(last.endIdx, endIdx);
        else stops.push({ startIdx, endIdx });
    };

    let i = 0;
    while (i < points.length - 1) {
        let j = i;
        while (j + 1 < points.length && !points[j + 1].newTrackSegment &&
               pointDistance(points[i], points[j + 1]) <= STOP_RADIUS_M) j++;

        if (j > i && points[j].time - points[i].time >= STOP_MIN_S * 1000) {
            add(i, j);
            i = j;
            continue;
        }
        const { ms, distM, fixed } = intervals[i];
        if (!fixed && ms >= STOP_MIN_S * 1000 && (distM / ms) * 3600 < STOP_MAX_KMH) add(i, i + 1);
        i++;
    }

    stops.forEach(s => { s.durationS = (points[s.endIdx].time - points[s.startIdx].time) / 1000; });
    return stops;
}

/** Lista de problemas de la grabación: { type, startIdx, endIdx, ... }, en orden de aparición. */
function detectIssues(points, intervals = computeIntervals(points), stops = detectStops(points, intervals)) {
    const issues = stops.map(s => ({ type: 'parada', ...s }));

    const addRuns = (type, count, matches) => {
        for (let k = 0; k < count; k++) {
            if (!matches(k)) continue;
            const start = k;
            while (k + 1 < count && matches(k + 1)) k++;
            issues.push({ type, startIdx: start, endIdx: k });
        }
    };
    const n = intervals.length;
    const timed = k => !points[k].timeMissing && !points[k + 1].timeMissing;
    addRuns('sin_hora', points.length, k => points[k].timeMissing);
    addRuns('hora_repetida', n, k => timed(k) && intervals[k].ms === 0);
    addRuns('hora_desordenada', n, k => timed(k) && intervals[k].ms < 0);
    addRuns('salto_gps', n, k => intervals[k].distM > JUMP_MIN_M &&
        (intervals[k].distM / Math.max(intervals[k].ms, 1000)) * 3600 > JUMP_KMH);

    // Los que son intervalos terminan en el punto siguiente.
    issues.forEach(x => { if (x.type !== 'parada' && x.type !== 'sin_hora') x.endIdx++; });
    return issues.sort((a, b) => a.startIdx - b.startIdx);
}

/** Altitud sin ruido: quita picos sueltos y promedia en una ventana de distancia. */
function smoothElevation(points, intervals) {
    const n = points.length;
    const clean = points.map((p, i) => {
        const r = Math.min(2, i, n - 1 - i);
        const w = points.slice(i - r, i + r + 1).map(q => q.ele).sort((a, b) => a - b);
        return w[r];
    });

    const cum = [0];
    intervals.forEach(iv => cum.push(cum[cum.length - 1] + iv.distM));
    const total = cum[n - 1];
    if (total < SMOOTH_STEP_M * 2) return clean;

    const steps = Math.ceil(total / SMOOTH_STEP_M);
    const step = total / steps;
    let grid = [];
    for (let g = 0, k = 0; g <= steps; g++) {
        const d = Math.min(g * step, total);
        while (k < n - 2 && cum[k + 1] < d) k++;
        const span = cum[k + 1] - cum[k];
        const f = span > 0 ? Math.min(1, (d - cum[k]) / span) : 0;
        grid.push(clean[k] + (clean[k + 1] - clean[k]) * f);
    }

    const half = Math.round(SMOOTH_HALF_WINDOW_M / 2 / step) || 1;
    for (let pass = 0; pass < 2; pass++) {
        const sum = [0];
        grid.forEach(v => sum.push(sum[sum.length - 1] + v));
        grid = grid.map((_, g) => {
            const r = Math.min(half, g, steps - g);
            return (sum[g + r + 1] - sum[g - r]) / (2 * r + 1);
        });
    }

    return cum.map(d => {
        const pos = Math.min(d / step, steps);
        const g = Math.min(Math.floor(pos), steps - 1);
        return grid[g] + (grid[g + 1] - grid[g]) * (pos - g);
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// Velocidad sugerida
// ─────────────────────────────────────────────────────────────────────────────
// [pendiente %, multiplicador de la velocidad en llano]. Entre valores se interpola.
const SPEED_CURVE = [
    [-40, 0.55], [-30, 0.65], [-16, 1.2], [-10, 1.7], [-5, 1.65], [-1.5, 1.2],
    [0, 1], [1.5, 0.89], [4, 0.66], [8, 0.415], [14, 0.275], [20, 0.22], [40, 0.175],
];

function suggestSpeedForSlope(slopePct, baseFlatKmh = DEFAULT_BASE_FLAT_KMH) {
    const s = Math.max(-40, Math.min(40, slopePct));
    let i = 1;
    while (SPEED_CURVE[i][0] < s) i++;
    const [s0, f0] = SPEED_CURVE[i - 1];
    const [s1, f1] = SPEED_CURVE[i];
    const v = baseFlatKmh * (f0 + ((f1 - f0) * (s - s0)) / (s1 - s0));
    return Math.max(3.5, Math.round(v * 10) / 10);
}

// ─────────────────────────────────────────────────────────────────────────────
// Tramos
// ─────────────────────────────────────────────────────────────────────────────
/** Límites de los tramos: une trozos vecinos de pendiente parecida hasta la longitud mínima. */
function findBoundaries(intervals, ele, minSegmentM) {
    const atomM = Math.max(25, minSegmentM / 8);
    const parts = [];
    const slope = p => (p.distM > 0 ? ((ele[p.end] - ele[p.start]) / p.distM) * 100 : 0);

    let start = 0, dist = 0;
    intervals.forEach((iv, k) => {
        dist += iv.distM;
        if (dist >= atomM || k === intervals.length - 1) {
            parts.push({ start, end: k + 1, distM: dist });
            start = k + 1;
            dist = 0;
        }
    });

    const maxCost = (minSegmentM / 2) * SLOPE_SPLIT_PCT ** 2;
    const cost = (a, b) => {
        const short = a.distM < minSegmentM || b.distM < minSegmentM;
        const total = a.distM + b.distM;
        if (!short && total > minSegmentM * MAX_SEGMENT_FACTOR) return Infinity;
        const c = total > 0 ? ((a.distM * b.distM) / total) * (slope(a) - slope(b)) ** 2 : 0;
        return short || c <= maxCost ? c : Infinity;
    };

    const costs = parts.slice(1).map((p, i) => cost(parts[i], p));
    while (parts.length > 1) {
        let best = 0;
        for (let i = 1; i < costs.length; i++) if (costs[i] < costs[best]) best = i;
        if (costs[best] === Infinity) break;
        const a = parts[best], b = parts[best + 1];
        parts.splice(best, 2, { start: a.start, end: b.end, distM: a.distM + b.distM });
        costs.splice(best, 1);
        if (best > 0) costs[best - 1] = cost(parts[best - 1], parts[best]);
        if (best < parts.length - 1) costs[best] = cost(parts[best], parts[best + 1]);
    }
    return parts;
}

function computeSegments(points, minSegmentM = DEFAULT_MIN_SEGMENT_M, baseFlatKmh = DEFAULT_BASE_FLAT_KMH) {
    if (points.length < 2) return [];
    const intervals = computeIntervals(points);
    detectStops(points, intervals).forEach(s => {
        for (let k = s.startIdx; k < s.endIdx; k++) intervals[k].fixed = true;
    });
    const ele = smoothElevation(points, intervals);

    return findBoundaries(intervals, ele, minSegmentM).map((part, num) => {
        const own = intervals.slice(part.start, part.end);
        const moving = own.filter(iv => !iv.fixed);
        const movingM = moving.reduce((a, iv) => a + iv.distM, 0);
        const movingS = moving.reduce((a, iv) => a + iv.ms, 0) / 1000;
        const durationS = own.reduce((a, iv) => a + iv.ms, 0) / 1000;

        let elePos = 0, eleNeg = 0;
        for (let k = part.start; k < part.end; k++) {
            const d = ele[k + 1] - ele[k];
            if (d > 0) elePos += d; else eleNeg -= d;
        }
        const deltaEle = ele[part.end] - ele[part.start];
        const slopePct = part.distM > 0 ? Math.max(-40, Math.min(40, (deltaEle / part.distM) * 100)) : 0;

        return {
            num,
            startIdx: part.start,
            endIdx: part.end,
            intervals: own,
            distM: part.distM,
            distKm: part.distM / 1000,
            movingM,
            durationS,
            stoppedS: durationS - movingS,
            speedKmh: movingS > 0 ? (movingM / movingS) * 3.6 : 0, // en movimiento, sin paradas
            eleStart: ele[part.start],
            eleEnd: ele[part.end],
            deltaEle, elePos, eleNeg, slopePct,
            tipo: slopePct >= SLOPE_FLAT_PCT ? 'SUBIDA' : slopePct <= -SLOPE_FLAT_PCT ? 'BAJADA' : 'LLANO',
            suggestedSpeedKmh: suggestSpeedForSlope(slopePct, baseFlatKmh),
            customSpeedKmh: null,
            mixed: false, // true si sus intervalos tienen velocidades distintas (ver applySpeeds)
        };
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// Recálculo de tiempos
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Los tramos sin editar conservan la duración exacta de cada intervalo; si van después de
 * uno editado, solo se desplazan. En los editados cambia el tiempo en movimiento.
 */
function recalculateTimes(points, segments) {
    let t = points[0].time.getTime();
    const result = [new Date(t)];
    for (const seg of segments) {
        for (const iv of seg.intervals) {
            const kmh = seg.mixed ? iv.kmh : seg.customSpeedKmh;
            t += kmh > 0 && seg.movingM > 0 && !iv.fixed ? (iv.distM / kmh) * 3600 : iv.ms;
            result.push(new Date(Math.round(t)));
        }
    }
    return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Exportación
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Genera el GPX sobre una copia del documento. Solo toca lo que ha cambiado: horas,
 * posiciones corregidas y puntos quitados (`removed`: puntos originales que ya no están).
 */
function generateGpxString(xmlDoc, points, resultTimes, hasSubseconds = false, removed = []) {
    const doc = xmlDoc.cloneNode(true);
    const nodes = Array.from(doc.getElementsByTagNameNS('*', 'trkpt'));

    points.forEach((p, k) => {
        const node = nodes[p.nodeIdx];
        if (p.moved) {
            node.setAttribute('lat', p.lat.toFixed(7));
            node.setAttribute('lon', p.lon.toFixed(7));
        }
        if (p.timeMissing || (!p.timeAdded && p.originalMs === resultTimes[k].getTime())) return;
        let timeEl = childByName(node, 'time');
        if (!timeEl) {
            timeEl = doc.createElementNS(node.namespaceURI, 'time');
            const ele = childByName(node, 'ele');
            node.insertBefore(timeEl, ele ? ele.nextSibling : node.firstChild);
        }
        timeEl.textContent = formatTime(resultTimes[k], hasSubseconds);
    });
    removed.forEach(p => nodes[p.nodeIdx].remove());

    const xml = new XMLSerializer().serializeToString(doc);
    return xml.startsWith('<?xml') ? xml : '<?xml version="1.0" encoding="UTF-8"?>\n' + xml;
}

function exportCsvString(segments) {
    const headers = [
        'Tramo', 'Puntos', 'Distancia (m)', 'Elev. Inicio (m)', 'Elev. Fin (m)',
        'Δ Elevación (m)', 'Pendiente (%)', 'Tipo', 'Parado (s)', 'Velocidad Original (km/h)',
        'Velocidad Sugerida (km/h)', 'Velocidad Final (km/h)', 'Editado',
    ];
    const rows = segments.map(s => [
        `#${String(s.num).padStart(2, '0')}`,
        `${s.startIdx + 1}–${s.endIdx + 1}`,
        s.distM.toFixed(1),
        s.eleStart.toFixed(1),
        s.eleEnd.toFixed(1),
        s.deltaEle.toFixed(1),
        s.slopePct.toFixed(2),
        s.tipo,
        s.stoppedS.toFixed(0),
        s.speedKmh.toFixed(2),
        s.suggestedSpeedKmh.toFixed(2),
        (s.customSpeedKmh !== null ? s.customSpeedKmh : s.speedKmh).toFixed(2),
        s.customSpeedKmh !== null ? 'SI' : 'NO',
    ].join(','));
    return [headers.join(','), ...rows].join('\n');
}
