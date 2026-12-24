package io.github.hatedrix.gpxeditor;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.database.Cursor;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/** Muestra la web incluida en la app y la conecta con los archivos del móvil. */
public class MainActivity extends Activity {

    // La web se sirve desde dentro de la app con su dirección pública: así guarda los datos con
    // normalidad y los servidores de mapas saben qué proyecto les pide las imágenes.
    private static final String HOST = "hatedrix.github.io";
    private static final String BASE = "/GPX_editor/";
    private static final String HOME = "https://" + HOST + BASE;

    private static final int PICK_FILE = 1;
    private static final int SAVE_FILE = 2;
    private static final int MAX_BYTES = 60 * 1024 * 1024;
    private static final int MIN_WEBVIEW = 87; // replaceChildren (86) e inset (87)

    private WebView web;
    private ValueCallback<Uri[]> pickCallback;
    private Uri incoming; // GPX recibido de otra app y aún sin abrir

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (saved == null) receive(getIntent());

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.fondo));
        root.setOnApplyWindowInsetsListener(MainActivity::fitSystemBars);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.fondo));
        root.addView(web);
        setContentView(root);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        // OpenStreetMap pide que cada app se identifique.
        settings.setUserAgentString(settings.getUserAgentString()
                + " GPXEditor/" + BuildConfig.VERSION_NAME + " (+https://github.com/Hatedrix/GPX_editor)");
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);

        web.addJavascriptInterface(new Bridge(), "AndroidApp");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new FilePicker());
        web.loadUrl(HOME);
        checkWebView();
    }

    /** Deja libres las barras del sistema, el recorte de la cámara y el teclado. */
    @SuppressWarnings("deprecation")
    private static WindowInsets fitSystemBars(View view, WindowInsets insets) {
        if (Build.VERSION.SDK_INT >= 30) {
            Insets i = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsets.CONSUMED;
        }
        view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
        return insets.consumeSystemWindowInsets();
    }

    private void checkWebView() {
        PackageInfo info = WebView.getCurrentWebViewPackage();
        if (info == null || info.versionName == null) return;
        try {
            if (Integer.parseInt(info.versionName.split("\\.")[0]) >= MIN_WEBVIEW) return;
        } catch (NumberFormatException e) {
            return;
        }
        new AlertDialog.Builder(this)
                .setMessage("Actualiza «WebView del sistema Android» en Google Play para que el editor funcione bien.")
                .setPositiveButton(android.R.string.ok, null)
                .show();
    }

    // ── GPX recibidos de otras apps ─────────────────────────────────────────────

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        receive(intent);
        // Si se está viendo la ayuda no hay editor: se vuelve a él y abre el archivo al cargar.
        if (incoming != null) web.evaluateJavascript(
                "typeof openIncoming === 'function' ? (openIncoming(), true) : false",
                done -> { if (!"true".equals(done)) web.loadUrl(HOME); });
    }

    @SuppressWarnings("deprecation")
    private synchronized void receive(Intent intent) {
        // Al volver desde "recientes", Android repite el último envío.
        if (intent == null || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(intent.getAction())) uri = intent.getData();
        else if (Intent.ACTION_SEND.equals(intent.getAction())) uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (uri != null && "content".equals(uri.getScheme())) incoming = uri;
    }

    private synchronized Uri takeIncoming() {
        Uri uri = incoming;
        incoming = null;
        return uri;
    }

    private String nameOf(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && cursor.getString(0) != null) return cursor.getString(0);
        } catch (RuntimeException e) {
            // Algunas apps no dan el nombre.
        }
        return "ruta.gpx";
    }

    private String read(Uri uri) throws IOException {
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) throw new IOException("sin contenido");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) > 0; ) {
                out.write(buffer, 0, n);
                if (out.size() > MAX_BYTES) throw new IOException("es demasiado grande");
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    // ── Guardar y compartir ─────────────────────────────────────────────────────

    private File pendingSave() {
        return new File(getCacheDir(), "guardar.tmp");
    }

    private static void write(File file, String content) throws IOException {
        try (OutputStream out = new FileOutputStream(file)) {
            out.write(content.getBytes(StandardCharsets.UTF_8));
        }
    }

    private void toast(String text) {
        runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show());
    }

    /** Lo que la web puede pedir a la app. Solo se cargan páginas propias (ver Pages). */
    private class Bridge {

        /** Devuelve el GPX recibido de otra app, o una cadena vacía si no hay. */
        @JavascriptInterface
        public String takeFile() throws JSONException {
            Uri uri = takeIncoming();
            if (uri == null) return "";
            JSONObject result = new JSONObject();
            try {
                result.put("name", nameOf(uri));
                result.put("text", read(uri));
            } catch (IOException | RuntimeException e) {
                result.put("error", String.valueOf(e.getMessage()));
            }
            return result.toString();
        }

        @JavascriptInterface
        public void save(String name, String type, String content) {
            try {
                // En un archivo, porque Android puede cerrar la app mientras se elige la carpeta.
                write(pendingSave(), content);
            } catch (IOException e) {
                toast("No se ha podido preparar el archivo.");
                return;
            }
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(type)
                    .putExtra(Intent.EXTRA_TITLE, name);
            runOnUiThread(() -> launch(intent, SAVE_FILE));
        }

        @JavascriptInterface
        public void share(String name, String type, String content) {
            File folder = SharedFileProvider.folder(MainActivity.this);
            File file = new File(folder, name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_"));
            try {
                folder.mkdirs();
                File[] old = folder.listFiles();
                if (old != null) for (File f : old) f.delete();
                write(file, content);
            } catch (IOException e) {
                toast("No se ha podido preparar el archivo.");
                return;
            }
            Uri uri = SharedFileProvider.uriFor(MainActivity.this, file);
            Intent send = new Intent(Intent.ACTION_SEND)
                    .setType(type)
                    .putExtra(Intent.EXTRA_STREAM, uri)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            send.setClipData(ClipData.newRawUri(name, uri));
            runOnUiThread(() -> startActivity(Intent.createChooser(send, null)));
        }
    }

    @SuppressWarnings("deprecation")
    private boolean launch(Intent intent, int request) {
        try {
            startActivityForResult(intent, request);
            return true;
        } catch (ActivityNotFoundException e) {
            toast("Este móvil no tiene un gestor de archivos.");
            return false;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (request == PICK_FILE && pickCallback != null) {
            pickCallback.onReceiveValue(uri == null ? null : new Uri[]{uri});
            pickCallback = null;
        } else if (request == SAVE_FILE) {
            if (uri == null) pendingSave().delete();
            else new Thread(() -> finishSave(uri)).start();
        }
    }

    private void finishSave(Uri uri) {
        try (InputStream in = new FileInputStream(pendingSave());
             OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
            if (out == null) throw new IOException();
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
            out.flush();
            toast("Guardado: " + nameOf(uri));
        } catch (IOException | RuntimeException e) {
            toast("No se ha podido guardar el archivo.");
            try {
                DocumentsContract.deleteDocument(getContentResolver(), uri); // no dejar uno vacío
            } catch (IOException | RuntimeException ignored) {
                // El proveedor no permite borrar.
            }
        } finally {
            pendingSave().delete();
        }
    }

    // ── Página ──────────────────────────────────────────────────────────────────

    private static boolean isOwn(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getHost())
                && uri.getPath() != null && uri.getPath().startsWith(BASE);
    }

    private class Pages extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (!isOwn(request.getUrl())) return null;
            String path = request.getUrl().getPath().substring(BASE.length());
            if (path.isEmpty()) path = "index.html";
            try {
                return new WebResourceResponse(typeOf(path), "utf-8", getAssets().open(path));
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                        Collections.emptyMap(), null);
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (isOwn(request.getUrl())) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
            } catch (ActivityNotFoundException e) {
                toast("No hay ninguna app para abrir el enlace.");
            }
            return true;
        }
    }

    private static String typeOf(String path) {
        switch (path.substring(path.lastIndexOf('.') + 1)) {
            case "html": return "text/html";
            case "css": return "text/css";
            case "js": return "text/javascript";
            case "json": return "application/json";
            case "png": return "image/png";
            default: return "text/plain";
        }
    }

    private class FilePicker extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (pickCallback != null) pickCallback.onReceiveValue(null);
            pickCallback = callback;
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*");
            if (!launch(intent, PICK_FILE)) {
                pickCallback.onReceiveValue(null);
                pickCallback = null;
            }
            return true;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // En el editor decide la web; en la ayuda y la privacidad se vuelve a la página anterior.
        web.evaluateJavascript("typeof goBack === 'function' ? goBack() : null", handled -> {
            if ("false".equals(handled)) moveTaskToBack(true);
            else if (!"true".equals(handled)) {
                if (web.canGoBack()) web.goBack();
                else moveTaskToBack(true);
            }
        });
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }
}
