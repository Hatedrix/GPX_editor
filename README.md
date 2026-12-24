# GPX Editor

[![EN](https://flagcdn.com/w20/gb.png) EN]: Proof that GPX files are easily editable and therefore KOMs and QOMs are easily achievable.

[![ES](https://flagcdn.com/w20/es.png) ES]: Prueba que demuestra que los GPX son fácimente editables y por tanto los KOM/QOM facilmente alcanzables.

Edita tus grabaciones GPX de bici, running o montaña: paradas, saltos del GPS, horas y velocidades. Funciona en el navegador y en Android.

** [Abrir GPX Editor](https://hatedrix.github.io/GPX_editor/)** · **[Descargar para Android](https://github.com/Hatedrix/GPX_editor/releases/latest)** 

[Ayuda](https://hatedrix.github.io/GPX_editor/ayuda.html) · [Privacidad](https://hatedrix.github.io/GPX_editor/privacidad.html)

Gratis y sin cuenta. Los archivos GPX no salen de tu dispositivo.

![El editor en un ordenador: mapa con la ruta, perfil de altitud y velocidad, y lista de tramos](capturas/ordenador.png)

## Cómo se usa

| 1. Abre tu ruta | 2. Corrige los problemas | 3. Ajusta velocidades | 4. Compara y descarga |
|:---:|:---:|:---:|:---:|
| ![Mapa y perfil de la ruta](capturas/mapa.png) | ![Lista de problemas detectados, con un botón para corregir cada uno](capturas/problemas.png) | ![Lista de tramos con las subidas seleccionadas](capturas/tramos.png) | ![Tabla con los datos originales y los nuevos](capturas/guardar.png) |
| Elige un archivo GPX o prueba con la ruta de ejemplo. | Revisa los fallos detectados y corrígelos de uno en uno o todos a la vez. | Si hace falta, cambia la velocidad de uno o varios tramos. | Comprueba el antes y el después. El archivo original no se modifica. |

## Qué hace

- Detecta saltos del GPS, horas repetidas o desordenadas y puntos sin hora, y propone cómo corregirlos.
- Aumenta o reduce la velocidad de los tramos a gusto del usuario.
- Muestra las paradas y permite acortarlas o quitarlas.
- Divide la ruta en tramos por pendiente.
- Repara archivos GPX dañados cuando es posible.
- Permite deshacer y guarda los cambios automáticamente en el dispositivo.
- Conserva el pulso y otros datos del archivo.
- Funciona sin conexión, salvo el mapa de fondo.

## App de Android

Descarga el archivo `.apk` de la [última versión](https://github.com/Hatedrix/GPX_editor/releases/latest) y ábrelo en el móvil. Necesita Android 8 o superior. Como no viene de Google Play, Android pedirá permiso para instalarla.

Hace lo mismo que la web y además abre y comparte archivos GPX con otras apps.

## Desarrollo

La web no necesita compilarse. Para probarla en local, con Python:

```
python -m http.server 8080 --bind 127.0.0.1 --directory app
```

Después, abre `http://localhost:8080/`.

- `app/`: la aplicación web. Cada cambio en `main` se publica solo. Los archivos nuevos se añaden también a `ASSETS`, en `app/sw.js`.
- `android/`: la app de Android, que incluye la misma web. GitHub la compila y la prueba en emuladores cuando cambia.

Para publicar otra versión de la APK, sube `versionCode` y `versionName` en `android/build.gradle` y lanza **Publicar APK** en la pestaña **Actions**.

## Errores y sugerencias

Escríbelos en [Issues](https://github.com/Hatedrix/GPX_editor/issues). Son públicos: no adjuntes una ruta que empiece o termine en tu casa.

## Licencia y créditos

Código con licencia [MIT](LICENSE).

- Mapa interactivo: [Leaflet](https://leafletjs.com/) 1.9.4, con [licencia BSD de 2 cláusulas](app/vendor/leaflet/LICENSE).
- Mapas: © [colaboradores de OpenStreetMap](https://www.openstreetmap.org/copyright), e [Instituto Geográfico Nacional](https://www.ign.es/) (CC BY 4.0).
