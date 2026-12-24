/**
 * Ediciones y correcciones
 * ========================
 * La grabación original nunca se modifica. Todo lo que hace el usuario es un "documento":
 *   { fixes: [...], speeds: [...], minSegmentM, baseSpeed }
 * que se aplica encima. Deshacer es volver al documento anterior.
 *
 * Los puntos se identifican por su `id`, que no cambia aunque una corrección quite otros.
 *
 * Correcciones (from y to son ids de punto):
 *   { op: 'duracion', from, to, ms, drop }  pone la duración del trozo y desplaza lo que sigue;
 *                                           con drop quita los puntos intermedios
 *   { op: 'reparto', from, to }             reparte el tiempo del trozo según la distancia
 *   { op: 'linea', from, to }               recoloca los puntos intermedios en línea recta
 *   { op: 'hora', from, to }                da por buena la hora estimada de puntos sin hora
 */

const JUMP_FIXED_KMH = 45;      // velocidad máxima que se acepta tras repartir un salto
const JUMP_MAX_SPREAD = 30;     // intervalos vecinos que se pueden usar para repartirlo
const JUMP_RETURN_MS = 120000;  // un salto y su vuelta se tratan juntos si pasan en este tiempo

function newEdits() {
    return { fixes: [], speeds: [], minSegmentM: DEFAULT_MIN_SEGMENT_M, baseSpeed: DEFAULT_BASE_FLAT_KMH };
}

// ─────────────────────────────────────────────────────────────────────────────
// Aplicar correcciones
// ─────────────────────────────────────────────────────────────────────────────
/** Devuelve una copia de los puntos con las correcciones aplicadas en orden. */
function applyFixes(original, fixes) {
    const points = original.map(p => ({ ...p }));
    let index = new Map(points.map((p, i) => [p.id, i]));

    for (const fix of fixes) {
        const a = index.get(fix.from), b = index.get(fix.to);
        if (a === undefined || b === undefined || b < a) continue;

        if (fix.op === 'hora') {
            for (let k = a; k <= b; k++) {
                if (!points[k].timeMissing) continue;
                points[k].timeMissing = false;
                points[k].timeAdded = true;
            }
        } else if (fix.op === 'reparto') {
            spreadTime(points, a, b, points[b].time - points[a].time);
        } else if (fix.op === 'linea') {
            const p = points[a], q = points[b], total = q.time - p.time;
            for (let k = a + 1; k < b; k++) {
                const f = total > 0 ? Math.max(0, Math.min(1, (points[k].time - p.time) / total)) : (k - a) / (b - a);
                points[k].lat = p.lat + (q.lat - p.lat) * f;
                points[k].lon = p.lon + (q.lon - p.lon) * f;
                points[k].moved = true;
            }
        } else if (fix.op === 'duracion') {
            const shift = fix.ms - (points[b].time - points[a].time);
            for (let k = b; k < points.length; k++) points[k].time = new Date(points[k].time.getTime() + shift);
            if (fix.drop) {
                points.splice(a + 1, b - a - 1);
                index = new Map(points.map((p, i) => [p.id, i]));
            } else {
                spreadTime(points, a, b, fix.ms);
            }
        }
    }
    return points;
}

function spreadTime(points, a, b, totalMs) {
    if (totalMs <= 0) return;
    // El mínimo evita que dos puntos en el mismo sitio vuelvan a tener la misma hora.
    const weights = [];
    for (let k = a; k < b; k++) weights.push(Math.max(0.5, pointDistance(points[k], points[k + 1])));
    const sum = weights.reduce((x, y) => x + y, 0);
    const start = points[a].time.getTime();
    let acc = 0;
    for (let k = a + 1; k < b; k++) {
        acc += weights[k - a - 1];
        points[k].time = new Date(Math.round(start + (totalMs * acc) / sum));
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Proponer correcciones
// ─────────────────────────────────────────────────────────────────────────────
function analyze(points) {
    const intervals = computeIntervals(points);
    const stops = detectStops(points, intervals);
    const inStop = new Uint8Array(intervals.length);
    stops.forEach(s => inStop.fill(1, s.startIdx, s.endIdx));

    let dist = 0, ms = 0;
    intervals.forEach((iv, k) => { if (!iv.fixed && !inStop[k] && iv.ms > 0) { dist += iv.distM; ms += iv.ms; } });
    return {
        points, intervals, inStop,
        issues: detectIssues(points, intervals, stops),
        typicalMs: dist > 0 && ms > 0 ? dist / ms : 10 / 3600, // metros por milisegundo
    };
}

/** Corrección que deja una parada en `ms` milisegundos (0 = quitarla). */
function stopFix(ctx, issue, ms) {
    const a = ctx.points[issue.startIdx], b = ctx.points[issue.endIdx];
    const minimum = Math.max(1000, Math.round(pointDistance(a, b) / ctx.typicalMs));
    return { op: 'duracion', from: a.id, to: b.id, ms: Math.max(minimum, Math.round(ms)), drop: true };
}

/** Propone cómo corregir un problema: { fix, text }, o null si no hay forma segura. */
function proposeFix(ctx, issue) {
    const { points, intervals, inStop } = ctx;
    const a = issue.startIdx, b = issue.endIdx;
    const make = (op, from, to, text, extra) => ({ fix: { op, from: points[from].id, to: points[to].id, ...extra }, text });

    switch (issue.type) {
    case 'parada':
        return { fix: stopFix(ctx, issue, 0), text: 'Quitar la parada' };

    case 'sin_hora':
        return make('hora', a, b, 'Poner la hora estimada a partir de los puntos vecinos');

    case 'hora_repetida': {
        const usable = k => k >= 0 && k < intervals.length && intervals[k].ms > 0 && !intervals[k].fixed &&
            (!inStop[k] || inStop[a]);
        if (usable(b)) return make('reparto', a, b + 1, 'Repartir el tiempo entre estos puntos');
        if (usable(a - 1)) return make('reparto', a - 1, b, 'Repartir el tiempo entre estos puntos');
        return null;
    }

    case 'hora_desordenada': {
        let lo = a, hi = b;
        for (let e = 0; e < 5; e++) {
            if (lo > 0 && !intervals[lo - 1].fixed) lo--;
            if (hi < points.length - 1 && !intervals[hi].fixed) hi++;
            if (points[hi].time - points[lo].time >= (hi - lo) * 200) {
                return make('reparto', lo, hi, 'Ordenar las horas de estos puntos');
            }
        }
        let dist = 0;
        for (let k = a; k < b; k++) dist += intervals[k].distM;
        const ms = Math.max(1000 * (b - a), Math.round(dist / ctx.typicalMs));
        return make('duracion', a, b, 'Continuar el reloj desde aquí (desplaza todo lo que sigue)', { ms, drop: false });
    }

    case 'salto_gps': {
        const path = (from, to) => {
            let d = 0;
            for (let k = from; k < to; k++) d += intervals[k].distM;
            return d;
        };
        const line = (from, to) => make('linea', from, to, `Recolocar ${to - from - 1} ${to - from === 2 ? 'punto' : 'puntos'} en línea recta`);
        if (b - a >= 2 && pointDistance(points[a], points[b]) < path(a, b) / 2) return line(a, b);

        const jump = pointDistance(points[a], points[b]);
        for (const other of ctx.issues) {
            if (other === issue || other.type !== 'salto_gps') continue;
            const from = Math.min(a, other.startIdx), to = Math.max(b, other.endIdx);
            const elapsed = points[to].time - points[from].time;
            if (elapsed >= 0 && elapsed <= JUMP_RETURN_MS && pointDistance(points[from], points[to]) < jump / 2) return line(from, to);
        }

        // No vuelve: el GPS se retrasó. Se reparte la distancia con los intervalos vecinos más lentos.
        let lo = a, hi = b, dist = path(a, b), ms = points[b].time - points[a].time;
        for (let step = 0; step < JUMP_MAX_SPREAD; step++) {
            const speed = k => (k < 0 || k >= intervals.length || intervals[k].fixed || intervals[k].ms < 0
                ? Infinity : intervals[k].distM / Math.max(1, intervals[k].ms));
            const left = speed(lo - 1), right = speed(hi);
            if (left === Infinity && right === Infinity) return null;
            const iv = left <= right ? intervals[--lo] : intervals[hi++];
            dist += iv.distM;
            ms += iv.ms;
            if (ms > 0 && (dist / ms) * 3600 <= JUMP_FIXED_KMH) {
                return make('reparto', lo, hi, `Repartir el salto entre ${hi - lo + 1} puntos vecinos`);
            }
        }
        return null;
    }
    }
    return null;
}

/** Corrige todos los problemas de un tipo. Repite porque una corrección puede cambiar las demás. */
function fixAll(original, fixes, type) {
    let result = fixes;
    for (let pass = 0; pass < 4; pass++) {
        const ctx = analyze(applyFixes(original, result));
        const batch = [];
        let last = -1;
        for (const issue of ctx.issues) {
            if (issue.type !== type) continue;
            const proposal = proposeFix(ctx, issue);
            if (!proposal || proposal.fix.from < last) continue;
            batch.push(proposal.fix);
            last = proposal.fix.to;
        }
        if (!batch.length) break;
        result = result.concat(batch);
    }
    return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Velocidades
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Añade velocidades: ranges = [{ from, to, kmh }], de id a id; kmh null = la original.
 * Se guardan por puntos y no por tramo, así sobreviven a un cambio de tramos.
 */
function setSpeeds(speeds, ranges) {
    let result = speeds;
    for (const r of ranges) {
        result = result.filter(s => s.from < r.from || s.to > r.to);
        if (r.kmh !== null || result.some(s => s.from < r.to && s.to > r.from)) result = result.concat(r);
    }
    return result;
}

/** Pone en cada tramo la velocidad editada que le corresponde. */
function applySpeeds(segments, speeds) {
    const speedAt = id => {
        for (let i = speeds.length - 1; i >= 0; i--) {
            if (id >= speeds[i].from && id < speeds[i].to) return speeds[i].kmh;
        }
        return null;
    };
    for (const seg of segments) {
        let ms = 0, first, uniform = true, any = false;
        for (const iv of seg.intervals) {
            if (iv.fixed) continue;
            iv.kmh = speeds.length ? speedAt(iv.id) : null;
            if (first === undefined) first = iv.kmh;
            uniform = uniform && iv.kmh === first;
            any = any || iv.kmh !== null;
            ms += iv.kmh !== null ? (iv.distM / iv.kmh) * 3600 : iv.ms;
        }
        seg.mixed = any && !uniform;
        seg.customSpeedKmh = !any ? null : uniform ? first : ms > 0 ? (seg.movingM / ms) * 3600 : null;
    }
}

function currentSpeed(seg) {
    return seg.customSpeedKmh !== null ? seg.customSpeedKmh : seg.speedKmh;
}

/** Totales para comparar el original con el resultado. */
function summarize(segments, durationS) {
    const sum = key => segments.reduce((a, s) => a + s[key], 0);
    const stoppedS = sum('stoppedS');
    const movingS = durationS - stoppedS;
    return {
        distM: sum('distM'), elePos: sum('elePos'), eleNeg: sum('eleNeg'),
        durationS, stoppedS, movingS,
        avgKmh: durationS > 0 ? (sum('distM') / durationS) * 3.6 : 0,
        movingKmh: movingS > 0 ? (sum('movingM') / movingS) * 3.6 : 0,
    };
}
