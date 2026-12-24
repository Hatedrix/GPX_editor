"""Prueba la APK en un emulador: abrir, corregir, guardar, compartir, Atrás y sin conexión.

Uso: python pruebas.py debug.apk release.apk carpeta_de_capturas
Necesita adb y el paquete websockets.
"""
import asyncio, json, os, re, subprocess, sys, time, traceback, urllib.request
import websockets

DEBUG, RELEASE, SHOTS = sys.argv[1:4]
PKG = 'io.github.hatedrix.gpxeditor'
ACT = PKG + '/.MainActivity'
os.makedirs(SHOTS, exist_ok=True)
failures = []


def adb(*args, check=True, raw=False):
    r = subprocess.run(['adb', *args], capture_output=True, timeout=90)
    if check and r.returncode:
        raise RuntimeError(f"adb {' '.join(args)}: {r.stderr.decode()[:300]}{r.stdout.decode()[:300]}")
    return r.stdout if raw else r.stdout.decode('utf-8', 'replace')


def sh(cmd, check=True):
    return adb('shell', cmd, check=check)


def shot(name):
    with open(f'{SHOTS}/{name}.png', 'wb') as f:
        f.write(adb('exec-out', 'screencap', '-p', raw=True))


def note(kind, title, text):
    print(f'::{kind} title={title}::' + str(text).replace('%', '%25').replace('\r', '').replace('\n', '%0A'), flush=True)


def test(name, ok, detail=''):
    note('notice' if ok else 'error', ('OK ' if ok else 'FALLO ') + name, detail or '-')
    if not ok:
        failures.append(name)


def wait(what, fn, seconds=20):
    end = time.time() + seconds
    while time.time() < end:
        try:
            value = fn()
            if value:
                return value
        except Exception:
            pass
        time.sleep(.5)
    raise RuntimeError('No ha ocurrido: ' + what)


def js(code):
    """Ejecuta código en la página de la app."""
    pid = sh('pidof ' + PKG).strip()
    adb('forward', 'tcp:9222', f'localabstract:webview_devtools_remote_{pid}')
    pages = json.load(urllib.request.urlopen('http://127.0.0.1:9222/json', timeout=5))
    url = next(p for p in pages if p['type'] == 'page')['webSocketDebuggerUrl']

    async def run():
        async with websockets.connect(url, max_size=None, origin=None) as ws:
            await ws.send(json.dumps({'id': 1, 'method': 'Runtime.evaluate', 'params': {
                'expression': code, 'awaitPromise': True, 'returnByValue': True}}))
            while True:
                r = json.loads(await asyncio.wait_for(ws.recv(), 20))
                if r.get('id') == 1:
                    if 'exceptionDetails' in r['result']:
                        raise RuntimeError(json.dumps(r['result']['exceptionDetails'])[:400])
                    return r['result']['result'].get('value')
    return asyncio.run(run())


def nodes():
    sh('uiautomator dump /sdcard/ui.xml')
    xml = sh('cat /sdcard/ui.xml')
    out = []
    for tag in re.findall(r'<node [^>]*>', xml):
        a = dict(re.findall(r'([\w-]+)="([^"]*)"', tag))
        x1, y1, x2, y2 = map(int, re.findall(r'\d+', a['bounds']))
        out.append((a.get('text', ''), a.get('content-desc', ''), a.get('package', ''), (x1 + x2) // 2, (y1 + y2) // 2))
    return out


def tap(pattern, seconds=20):
    n = wait('ver ' + pattern, lambda: next((n for n in nodes() if re.fullmatch(pattern, n[0], re.I) or re.fullmatch(pattern, n[1], re.I)), None), seconds)
    sh(f'input tap {n[3]} {n[4]}')


def front():
    return sh("dumpsys activity activities | grep -E 'mResumedActivity|topResumedActivity' | head -2", check=False)


def gpx(points, name):
    rows = ''.join(f'<trkpt lat="{42 + i * 1e-4:.6f}" lon="-1.500000"><ele>{500 + i % 40}</ele>'
                   f'<time>2026-01-01T{9 + i // 1200:02d}:{i // 20 % 60:02d}:{i % 20 * 3:02d}Z</time></trkpt>' for i in range(points))
    with open(name, 'w') as f:
        f.write(f'<?xml version="1.0"?><gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>{rows}</trkseg></trk></gpx>')


def loaded(count):
    return lambda: js("typeof state==='object' && document.body.dataset.loaded==='true' && state.points.length") == count


def step(fn):
    try:
        fn()
    except Exception as e:
        shot('fallo_' + fn.__name__)
        test(fn.__name__, False, f'{e}\n{traceback.format_exc()[-500:]}\nDelante: {front()}')


def inicio():
    adb('install', '-r', DEBUG)
    sh(f'am start -W -n {ACT}')
    wait('arrancar', lambda: js("typeof state==='object'"), 60)
    test('arranque', True, js("navigator.userAgent + ' | ' + location.href + ' | ' + isSecureContext"))
    shot('1_inicio')
    js("document.getElementById('btn-demo').click()")
    wait('cargar el ejemplo', loaded(761))
    tiles = "[...document.querySelectorAll('.leaflet-tile')].filter(x=>x.naturalWidth>0).length"
    try:
        wait('cargar el mapa', lambda: js(tiles) >= 4, 30)
    except RuntimeError:
        # Se separa un fallo de red del emulador de un rechazo del servidor de mapas.
        print(sh('ping -c 2 tile.openstreetmap.org', check=False))
        js("mapView.map && mapView.map.setZoom(mapView.map.getZoom()+1)")
        time.sleep(10)
    r = js("(()=>{const t=[...document.querySelectorAll('.leaflet-tile')];return {red:navigator.onLine,url:t[0]&&t[0].src,teselas:t.length,cargadas:t.filter(x=>x.naturalWidth>0).length,ancho:[document.documentElement.scrollWidth,innerWidth]}})()")
    shot('2_mapa')
    test('mapa', r['cargadas'] > 0 and r['ancho'][0] <= r['ancho'][1], r)


def abrir_desde_otra_app():
    gpx(300, 'externa.gpx')
    adb('push', 'externa.gpx', '/sdcard/Download/externa.gpx')
    sh('content call --uri content://media --method scan_file --arg /sdcard/Download/externa.gpx', check=False)
    sh('am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/externa.gpx', check=False)
    found = wait('indexar el archivo', lambda: re.search(r'_id=(\d+)', sh("content query --uri content://media/external/file --projection _id --where \"_display_name='externa.gpx'\"")))
    uri = f'content://media/external/file/{found[1]}'
    out = sh(f'am start -W -a android.intent.action.VIEW -d {uri} -t application/gpx+xml --grant-read-uri-permission {PKG}', check=False)
    wait('abrir ' + out, loaded(300))
    test('abrir con la app ya abierta', True, js('state.fileName'))
    sh(f'am force-stop {PKG}')
    gpx(400, 'externa2.gpx')
    # Con la app cerrada, y como archivo genérico, igual que lo mandan muchas apps.
    sh(f'run-as {PKG} mkdir -p cache/compartir')
    adb('push', 'externa2.gpx', '/data/local/tmp/externa2.gpx')
    sh(f'cat /data/local/tmp/externa2.gpx | run-as {PKG} sh -c "cat > cache/compartir/externa2.gpx"')
    sh(f'am start -W -n {ACT} -a android.intent.action.SEND -t application/octet-stream --eu android.intent.extra.STREAM content://{PKG}.compartir/externa2.gpx')
    wait('abrir con la app cerrada', loaded(400), 40)
    test('compartir hacia la app cerrada', True, js('state.fileName'))
    resolved = sh(f'cmd package query-activities --brief -a android.intent.action.VIEW -d content://x/y -t application/octet-stream', check=False)
    test('aparece en "Abrir con"', PKG in resolved, resolved[-300:])


def elegir_archivo():
    # El toque tiene que ser real: la página no puede abrir el selector por su cuenta.
    tap('Abrir')
    wait('el selector', lambda: 'documentsui' in front())
    time.sleep(2)
    shot('3_selector')
    if not any(n[0] == 'externa.gpx' for n in nodes()):
        tap('Show roots|Mostrar raíces')
        time.sleep(1)
        tap('Downloads|Descargas')
        time.sleep(2)
    tap('externa.gpx')
    wait('cargar el elegido', loaded(300))
    test('elegir con el botón Abrir', True)


def guardar():
    js("(()=>{state.selected.clear();selectWhere((s,i)=>i===0);document.getElementById('btn-faster').click();setTab('save')})()")
    expected = js('state.points.length')
    time.sleep(1)
    js("document.getElementById('btn-download-gpx').click()")
    wait('la pantalla de guardar', lambda: 'documentsui' in front())
    time.sleep(2)
    shot('4_guardar')
    tap('Save|Guardar')
    path = wait('el archivo', lambda: sh("find /sdcard/ -name 'externa_editado*' 2>/dev/null", check=False).strip()).splitlines()[0]
    count = lambda: sh(f"grep -o '<trkpt' '{path}' | wc -l").strip()
    start = time.time()
    try:
        wait('escribir el archivo', lambda: count() == str(expected), 15)
    except RuntimeError:
        pass
    test('guardar', count() == str(expected), f"{path}: {count()} puntos de {expected} en {time.time() - start:.1f} s, {sh(f'ls -l {path}')} {sh(f'head -c 300 {path}')}")


def compartir():
    js("setTab('save')")
    js("document.getElementById('btn-share').click()")
    wait('el menú de compartir', lambda: re.search('Chooser|Resolver', front()))
    time.sleep(2)
    shot('5_compartir')
    files = sh(f'run-as {PKG} ls cache/compartir').split()
    test('compartir', files == ['externa_editado.gpx'], files)
    sh('input keyevent BACK')
    wait('volver', lambda: PKG in front())


def boton_atras():
    js("selectWhere(()=>false); setTab('issues')")
    sh('input keyevent BACK')
    time.sleep(1)
    tab = js('document.body.dataset.tab')
    js("location.href='ayuda.html'")
    wait('la ayuda', lambda: 'ayuda' in js('location.href'))
    sh('input keyevent BACK')
    wait('volver de la ayuda', loaded(300))
    sh('input keyevent BACK')
    time.sleep(2)
    test('botón Atrás', tab == 'map' and PKG not in front(), f'{tab} | {front()}')


def sin_conexion_y_recuperar():
    before = js('state.edits.speeds.length')
    sh(f'am force-stop {PKG}')
    sh('svc wifi disable; svc data disable')
    time.sleep(3)
    sh(f'am start -W -n {ACT}')
    wait('arrancar sin red', loaded(300), 40)
    online = js("fetch('https://www.ign.es/favicon.ico',{mode:'no-cors'}).then(()=>1,()=>0)")
    test('sin conexión y con los cambios guardados', js('state.edits.speeds.length') == before > 0, f'cambios: {before}, red: {online}')
    js("setTab('save')")
    time.sleep(1)
    shot('6_guardar_app')
    sh('svc wifi enable; svc data enable')


def version_final():
    adb('uninstall', PKG)
    adb('install', RELEASE)
    sh('logcat -c')
    sh(f'am start -W -n {ACT}')
    try:
        visible = wait('ver la portada', lambda: any('ejemplo' in n[0] for n in nodes()), 30)
    except RuntimeError:
        visible = False
    ahead = ''
    for _ in range(20):  # la consulta puede coincidir con un cambio de ventana
        ahead = front()
        if PKG in ahead:
            break
        time.sleep(.5)
    shot('7_version_final')
    crash = sh("logcat -d -s AndroidRuntime:E", check=False)
    flags = sh(f"dumpsys package {PKG} | grep -E 'flags=|versionName'")
    test('versión final firmada', PKG in ahead and 'FATAL' not in crash and visible and 'DEBUGGABLE' not in flags, f'visible: {visible}, delante: {ahead}\n{flags}\n{crash[-600:]}')


sh('settings put global window_animation_scale 0', check=False)
for s in (inicio, abrir_desde_otra_app, elegir_archivo, guardar, compartir, boton_atras, sin_conexion_y_recuperar, version_final):
    step(s)
print('FALLOS:', failures)
sys.exit(bool(failures))
