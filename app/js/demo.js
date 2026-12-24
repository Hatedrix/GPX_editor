/** Ruta de ejemplo inventada, con una parada, un pico del GPS y horas repetidas para probar las correcciones. */
function demoGpx() {
    const start = Date.parse('2026-05-01T08:00:00Z');
    const out = [];
    let t = 0, lat = 40.79, lon = -4.01, heading = 0.6;
    const add = (la, lo, ele, sec) => out.push(
        `<trkpt lat="${la.toFixed(6)}" lon="${lo.toFixed(6)}"><ele>${ele.toFixed(1)}</ele><time>${new Date(start + sec * 1000).toISOString().replace('.000', '')}</time></trkpt>`);

    for (let i = 0; i <= 700; i++) {
        const f = i / 700;
        const ele = 1200 + 330 * Math.sin(Math.PI * f) ** 1.5 + 12 * Math.sin(i / 23);
        const climbing = f < 0.5;
        const jump = i === 480 ? 0.003 : 0;
        add(lat + jump, lon, ele, i % 90 === 40 ? t - 4 : t); // cada tanto, la hora del punto anterior
        if (i === 350) for (let k = 0; k < 60; k++) { t += 5; add(lat + 0.00001 * (k % 3), lon + 0.00001 * (k % 2), ele, t); }
        t += 4;
        const metres = (climbing ? 2.6 : 6.5) * 4;
        heading += 0.009 + 0.05 * Math.sin(i / 17);
        lat += (metres * Math.cos(heading)) / 111195;
        lon += (metres * Math.sin(heading)) / 84200;
    }
    return `<gpx version="1.1" creator="GPX Editor" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Ruta de ejemplo</name><trkseg>\n${out.join('\n')}\n</trkseg></trk></gpx>`;
}
