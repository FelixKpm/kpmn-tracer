package de.kpmn.tracer

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaScannerConnection
import android.provider.OpenableColumns
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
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
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.ScaleAndRotateTransformation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.FileInputStream
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap

/**
 * Hülle um die Web-Oberfläche (assets/web): Tracer und Scorecard Studio laufen in einer WebView.
 * Die Seiten werden über https://appassets.androidplatform.net ausgeliefert, damit Speicher
 * (localStorage), ES-Module und Video-Wiedergabe wie in einem normalen Browser funktionieren.
 * Native Teile: Dateiauswahl, Video-Vorbereitung (Proxy), Speichern in Galerie/Downloads, Teilen,
 * Bildschirm wach halten.
 */
@UnstableApi
class MainActivity : ComponentActivity() {

    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val pickFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val cb = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        cb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res.resultCode, res.data))
    }

    private val askStorage = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    private val pickVideo = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) prepareVideo(uri) else js("window.KPMNNative && KPMNNative.onCancel()")
    }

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
            // vorbereitete Videos (Proxy) aus dem Cache
            .addPathHandler("/clip/") { path ->
                val f = File(clipDir, path.substringAfterLast('/'))
                if (f.isFile) WebResourceResponse("video/mp4", null, FileInputStream(f)) else null
            }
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
        transformer?.cancel()
        web.destroy()
        super.onDestroy()
    }

    // ------------------------------------------------------------------ Video vorbereiten
    // Handy-Videos (4K, 60 fps, HEVC, HDR) spielt die WebView oft nicht oder nur ruckelnd ab.
    // Wie die Desktop-App arbeitet der Editor deshalb mit einer Vorschau-Kopie: H.264, kurze Seite
    // höchstens 1080 px, HDR nach SDR umgerechnet, Ton und Bildrate bleiben erhalten.

    private val clipDir get() = File(cacheDir, "clip")
    private var transformer: Transformer? = null
    private val main = Handler(Looper.getMainLooper())

    private fun js(code: String) = runOnUiThread { web.evaluateJavascript(code, null) }
    private fun jsCall(fn: String, arg: Any) =
        js("window.KPMNNative && KPMNNative.$fn(" + (if (arg is String) JSONObject.quote(arg) else arg.toString()) + ")")

    private fun probe(uri: Uri): JSONObject {
        val info = JSONObject()
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                info.put("name", c.getString(0) ?: "clip.mp4")
                info.put("size", if (c.isNull(1)) 0L else c.getLong(1))
            }
        }
        if (!info.has("name")) info.put("name", "clip.mp4")
        val r = MediaMetadataRetriever()
        try {
            r.setDataSource(this, uri)
            fun meta(key: Int) = r.extractMetadata(key)
            val w = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
            val h = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
            val rot = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
            val durMs = meta(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            val swap = rot == 90 || rot == 270
            info.put("srcW", if (swap) h else w)
            info.put("srcH", if (swap) w else h)
            info.put("duration", durMs / 1000.0)
            var fps = 0.0
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && durMs > 0) {
                val n = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT)?.toIntOrNull() ?: 0
                if (n > 1) fps = n / (durMs / 1000.0)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val tr = meta(MediaMetadataRetriever.METADATA_KEY_COLOR_TRANSFER)?.toIntOrNull()
                info.put("hdr", tr == 6 || tr == 7) // ST2084 (PQ) / HLG
            }
            if (fps <= 0) fps = extractorFps(uri)
            info.put("fps", snapFps(fps))
        } finally {
            r.release()
        }
        return info
    }

    private fun extractorFps(uri: Uri): Double {
        val ex = MediaExtractor()
        try {
            ex.setDataSource(this, uri, null)
            for (i in 0 until ex.trackCount) {
                val f = ex.getTrackFormat(i)
                if (f.getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true && f.containsKey(MediaFormat.KEY_FRAME_RATE)) {
                    return try { f.getInteger(MediaFormat.KEY_FRAME_RATE).toDouble() } catch (e: Exception) { f.getFloat(MediaFormat.KEY_FRAME_RATE).toDouble() }
                }
            }
        } catch (e: Exception) {
            // ohne Angabe: Web-Seite schätzt selbst
        } finally {
            ex.release()
        }
        return 0.0
    }

    private fun snapFps(f: Double): Double {
        if (f <= 0) return 0.0
        val std = doubleArrayOf(23.976, 24.0, 25.0, 29.97, 30.0, 48.0, 50.0, 59.94, 60.0, 90.0, 100.0, 119.88, 120.0, 240.0)
        val best = std.minByOrNull { kotlin.math.abs(it - f) }!!
        return if (kotlin.math.abs(best - f) / best < 0.015) best else Math.round(f * 100) / 100.0
    }

    private fun prepareVideo(uri: Uri) {
        transformer?.cancel()
        val info = try {
            probe(uri)
        } catch (e: Exception) {
            jsCall("onError", "Das Video kann nicht gelesen werden (${e.message ?: e.javaClass.simpleName}).")
            return
        }
        clipDir.mkdirs()
        clipDir.listFiles()?.forEach { it.delete() }
        val out = File(clipDir, "proxy_${System.currentTimeMillis()}.mp4")
        jsCall("onStart", info)

        val short = minOf(info.optInt("srcW"), info.optInt("srcH"))
        val effects = if (short > PROXY_SHORT_SIDE) {
            // gleichmäßig verkleinern: unabhängig von Hoch-/Querformat und Rotations-Metadaten
            val k = PROXY_SHORT_SIDE.toFloat() / short
            Effects(listOf(), listOf(ScaleAndRotateTransformation.Builder().setScale(k, k).build()))
        } else Effects.EMPTY
        val item = EditedMediaItem.Builder(MediaItem.fromUri(uri)).setEffects(effects).build()
        val composition = Composition.Builder(listOf(EditedMediaItemSequence(listOf(item))))
            .setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
            .build()
        val fps = info.optDouble("fps", 30.0).let { if (it > 0) it else 30.0 }
        val bitrate = (PROXY_SHORT_SIDE * PROXY_SHORT_SIDE * 16.0 / 9.0 * fps * 0.17).toInt().coerceIn(8_000_000, 30_000_000)
        val encoders = DefaultEncoderFactory.Builder(this)
            .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(bitrate).build())
            .build()
        val t = Transformer.Builder(this)
            .setVideoMimeType(MimeTypes.VIDEO_H264)
            .setAudioMimeType(MimeTypes.AUDIO_AAC)
            .setEncoderFactory(encoders)
            .addListener(object : Transformer.Listener {
                override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                    transformer = null
                    info.put("url", "https://$HOST/clip/${out.name}")
                    jsCall("onReady", info)
                }

                override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                    transformer = null
                    out.delete()
                    jsCall("onError", "Video konnte nicht umgewandelt werden: ${exportException.errorCodeName}")
                }
            })
            .build()
        transformer = t
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        t.start(composition, out.absolutePath)
        val holder = ProgressHolder()
        main.post(object : Runnable {
            override fun run() {
                if (transformer !== t) {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    return
                }
                if (t.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) jsCall("onProgress", holder.progress)
                main.postDelayed(this, 300)
            }
        })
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

        /** Nativer Video-Dialog + Vorbereitung; Ergebnis kommt über window.KPMNNative zurück. */
        @JavascriptInterface
        fun pickVideo() {
            runOnUiThread { this@MainActivity.pickVideo.launch("video/*") }
        }

        @JavascriptInterface
        fun cancelVideo() {
            runOnUiThread {
                transformer?.cancel()
                transformer = null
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
        private const val PROXY_SHORT_SIDE = 1080
    }
}
