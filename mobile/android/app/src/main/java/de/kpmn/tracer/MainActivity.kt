package de.kpmn.tracer

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap

/**
 * Hülle um die Web-Oberfläche (assets/web): Tracer und Scorecard Studio laufen in einer WebView.
 * Die Seiten werden über https://appassets.androidplatform.net ausgeliefert, damit Speicher
 * (localStorage), ES-Module und Video-Wiedergabe wie in einem normalen Browser funktionieren.
 * Native Teile: Dateiauswahl, Speichern in Galerie/Downloads, Teilen, Bildschirm wach halten.
 */
class MainActivity : ComponentActivity() {

    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val pickFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val cb = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        cb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res.resultCode, res.data))
    }

    private val askStorage = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        val root = FrameLayout(this).apply { setBackgroundColor(0xFF0B1528.toInt()) }
        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        // Statusleiste, Navigationsleiste, Kamera-Aussparung und Tastatur freihalten
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
            )
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }

        val assets = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            loadWithOverviewMode = true
            useWideViewPort = true
            builtInZoomControls = false
        }
        web.setBackgroundColor(0xFF0B1528.toInt())
        web.addJavascriptInterface(Bridge(), "KPMNAndroid")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assets.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.host == HOST) return false
                // externe Links (z. B. GitHub) im Browser öffnen
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    pickFile.launch(params.createIntent())
                    true
                } catch (e: Exception) {
                    fileCallback = null
                    false
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else finish()
            }
        })

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED
        ) askStorage.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)

        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl("https://$HOST/assets/web/index.html")
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    /** Dateien aus der Web-Oberfläche in Stücken (Base64) entgegennehmen und öffentlich speichern. */
    inner class Bridge {
        private inner class Pending(val name: String, val mime: String, val file: File) {
            var uri: Uri? = null
        }

        private val pending = ConcurrentHashMap<String, Pending>()
        private var counter = 0

        @JavascriptInterface
        fun begin(name: String, mime: String): String {
            val id = "f" + (++counter)
            val safe = name.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "kpmn" }
            val tmp = File(cacheDir, "save_$id.tmp").apply { delete() }
            pending[id] = Pending(safe, mime.ifBlank { "application/octet-stream" }, tmp)
            return id
        }

        @JavascriptInterface
        fun append(id: String, b64: String): Boolean {
            val p = pending[id] ?: return false
            return try {
                FileOutputStream(p.file, true).use { it.write(Base64.decode(b64, Base64.DEFAULT)) }
                true
            } catch (e: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun abort(id: String) {
            pending.remove(id)?.file?.delete()
        }

        /** Speichert die Datei, liefert eine lesbare Ortsangabe oder "" bei Fehler. */
        @JavascriptInterface
        fun finish(id: String): String {
            val p = pending[id] ?: return ""
            return try {
                val (dir, label) = when {
                    p.mime.startsWith("image/") -> Environment.DIRECTORY_PICTURES to "Galerie › Bilder › KPMN Tracer"
                    p.mime.startsWith("video/") -> Environment.DIRECTORY_MOVIES to "Galerie › Filme › KPMN Tracer"
                    else -> Environment.DIRECTORY_DOWNLOADS to "Downloads › KPMN Tracer"
                }
                p.uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) saveQ(p, dir) else saveLegacy(p, dir)
                p.file.delete()
                label
            } catch (e: Exception) {
                p.file.delete()
                pending.remove(id)
                ""
            }
        }

        private fun saveQ(p: Pending, dir: String): Uri {
            val collection = when (dir) {
                Environment.DIRECTORY_PICTURES -> MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                Environment.DIRECTORY_MOVIES -> MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                else -> MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            }
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, p.name)
                put(MediaStore.MediaColumns.MIME_TYPE, p.mime)
                put(MediaStore.MediaColumns.RELATIVE_PATH, "$dir/KPMN Tracer")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = contentResolver.insert(collection, values) ?: error("insert failed")
            contentResolver.openOutputStream(uri)?.use { out -> p.file.inputStream().use { it.copyTo(out) } }
                ?: error("open failed")
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            contentResolver.update(uri, values, null, null)
            return uri
        }

        @Suppress("DEPRECATION")
        private fun saveLegacy(p: Pending, dir: String): Uri {
            val folder = File(Environment.getExternalStoragePublicDirectory(dir), "KPMN Tracer").apply { mkdirs() }
            var target = File(folder, p.name)
            var n = 1
            while (target.exists()) {
                target = File(folder, p.name.substringBeforeLast('.') + " ($n)." + p.name.substringAfterLast('.', "bin"))
                n++
            }
            p.file.copyTo(target)
            MediaScannerConnection.scanFile(this@MainActivity, arrayOf(target.absolutePath), arrayOf(p.mime), null)
            return FileProvider.getUriForFile(this@MainActivity, "$packageName.files", target)
        }

        @JavascriptInterface
        fun share(id: String) {
            val p = pending[id] ?: return
            val uri = p.uri ?: return
            runOnUiThread {
                val send = Intent(Intent.ACTION_SEND).apply {
                    type = p.mime
                    putExtra(Intent.EXTRA_STREAM, uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                runCatching { startActivity(Intent.createChooser(send, "Teilen")) }
            }
        }

        @JavascriptInterface
        fun toast(msg: String) {
            runOnUiThread { Toast.makeText(this@MainActivity, msg, Toast.LENGTH_LONG).show() }
        }

        @JavascriptInterface
        fun keepAwake(on: Boolean) {
            runOnUiThread {
                if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    companion object {
        private const val HOST = "appassets.androidplatform.net"
    }
}
