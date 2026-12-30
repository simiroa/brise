import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
// 릴리즈 서명: mobile-shell/keystore.properties(gitignore) 의 storeFile·storePassword·keyAlias·keyPassword.
// 없거나 비면 릴리즈 빌드는 **실패**한다 — 디버그 키로 폴백하면 서명이 섞여 폰 앱 업데이트가 깨진다.
val ksFile = rootProject.file("keystore.properties")
val ksProps = Properties().also { p -> if (ksFile.exists()) ksFile.inputStream().use { p.load(it) } }
val ksKeys = listOf("storeFile", "storePassword", "keyAlias", "keyPassword")
val ksMissing = ksKeys.filter { ksProps.getProperty(it).isNullOrBlank() }
val ksStore = ksProps.getProperty("storeFile")?.trim()?.takeIf { it.isNotEmpty() }
    ?.let { rootProject.file(it).takeIf { f -> f.exists() } ?: file(it).takeIf { f -> f.exists() } }
val releaseSigningError: String? = when {
    !ksFile.exists() -> "mobile-shell/keystore.properties 가 없어요"
    ksMissing.isNotEmpty() -> "keystore.properties 에 빈 값이 있어요(${ksMissing.joinToString()})"
    ksStore == null -> "keystore.properties 의 storeFile 경로에 파일이 없어요"
    else -> null
}

android {
    namespace = "com.brise.shell"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.brise.shell"
        minSdk = 26
        targetSdk = 35
        // versionCode 는 단조 증가만 — 값을 내리면 폰에서 덮어 설치가 안 된다.
        versionCode = 4
        versionName = "0.4-s1"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    // 릴리즈 lint(lintVitalRelease)의 오탐: 액티비티는 ComponentActivity 이고 Fragment 는 쓰지 않는다.
    // 옛 fragment 가 전이 의존성으로 끌려와도 FragmentActivity 를 안 쓰니 해당 결함 경로가 없다.
    lint { disable += "InvalidFragmentVersionForActivityResult" }
    signingConfigs {
        if (releaseSigningError == null) create("release") {
            storeFile = ksStore
            storePassword = ksProps.getProperty("storePassword").trim()
            keyAlias = ksProps.getProperty("keyAlias").trim()
            keyPassword = ksProps.getProperty("keyPassword").trim()
        }
    }
    buildTypes {
        release { signingConfig = signingConfigs.findByName("release") }
    }
}

gradle.taskGraph.whenReady {
    if (releaseSigningError != null && allTasks.any { it.project == project && it.name.contains("Release") })
        throw GradleException("릴리즈 서명 불가: $releaseSigningError (디버그 키로 대신 서명하지 않아요)")
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    // OnBackPressedCallback + registerForActivityResult (ComponentActivity)
    implementation("androidx.activity:activity-ktx:1.9.3")
    // WebViewCompat.addWebMessageListener (origin 허용목록 브리지)
    implementation("androidx.webkit:webkit:1.12.1")
    // QR 스캔 (Google Play 서비스 제공 UI — 카메라 권한 불필요)
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    // 앱이 닫혀 있어도 15분마다 대기열 올리기·읽기용 사본 받기 (SyncWorker)
    implementation("androidx.work:work-runtime-ktx:2.9.1")
}
