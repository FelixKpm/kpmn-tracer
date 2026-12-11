plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "de.kpmn.tracer"
    compileSdk = 35
    defaultConfig {
        applicationId = "de.kpmn.tracer.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "0.2.0"
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            // Ohne eigenen Schlüssel mit dem Debug-Schlüssel signieren, damit die APK installierbar ist.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/webassets"))
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    // Vorschau-Kopie großer Handy-Videos (4K/60, HEVC, HDR -> 1080p H.264 SDR)
    implementation("androidx.media3:media3-transformer:1.5.1")
    implementation("androidx.media3:media3-effect:1.5.1")
    implementation("androidx.media3:media3-common:1.5.1")
}

// Web-Oberfläche (mobile/web) und Scorecard Studio (kpmn_tracer/scorecard, einzige Quelle) in die
// App-Assets kopieren. Entspricht mobile/build_web.py.
val webAssets by tasks.registering {
    val webDir = rootProject.file("../web")
    val studioDir = rootProject.file("../../kpmn_tracer/scorecard")
    val out = layout.buildDirectory.dir("generated/webassets/web")
    inputs.dir(webDir)
    inputs.dir(studioDir)
    outputs.dir(out)
    doLast {
        val target = out.get().asFile
        target.deleteRecursively()
        webDir.copyRecursively(target)
        val sc = File(target, "scorecard").apply { mkdirs() }
        File(studioDir, "themes.js").copyTo(File(sc, "themes.js"), overwrite = true)
        val hook = "<script src=\"themes.js\"></script>"
        val html = File(studioDir, "studio.html").readText()
        check(html.contains(hook)) { "studio.html: Einbindungsstelle für bridge.js nicht gefunden" }
        val inject = "<script src=\"../js/bridge.js\"></script>\n<script src=\"../js/studio-home.js\"></script>\n"
        File(sc, "studio.html").writeText(html.replaceFirst(hook, inject + hook))
    }
}
tasks.named("preBuild") { dependsOn(webAssets) }
