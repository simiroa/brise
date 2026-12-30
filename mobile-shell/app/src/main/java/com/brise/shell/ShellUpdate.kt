package com.brise.shell

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.concurrent.thread

/** PC 가 들고 있는 새 APK 의 정보(`/api/v1/shell/info`). */
data class UpdateInfo(val versionCode: Int, val versionName: String, val sha256: String, val sizeBytes: Long)

/**
 * 폰 앱(셸)이 PC 번들 APK 보다 오래됐으면 "새 앱이 있어요" → 내려받기 → 설치 화면까지 안내한다.
 * 자동 설치는 Android 가 막으므로 한계는 시스템 설치 화면이다.
 *
 * 흐름: [checkIfDue] 가 `GET /api/v1/shell/info` 를 Bearer + `X-Brise-Shell: <versionCode>` 로 부르면 서버가 비교해
 * `update_available` 를 준다(헤더 없는 옛 클라이언트에는 이 필드가 없다). 토큰은 URL 이 아니라 헤더로만 보낸다.
 * "나중에" 는 같은 versionCode 를 하루 동안 다시 묻지 않는다.
 *
 * ponytail: 천장 — 한 번에 통째로 내려받아 sha256 을 맞춘 뒤 설치한다(수 MB). 이어받기·백그라운드 다운로드는 없다.
 */
class ShellUpdate(private val act: Activity) {
    private val prefs = act.getSharedPreferences("brise_update", Context.MODE_PRIVATE)
    private val ui = Handler(Looper.getMainLooper())
    @Volatile private var busy = false
    private var lastTryAt = 0L
    /** 설치 허용 설정에 다녀오는 동안 들고 있는 APK. [onResume] 이 이어서 설치한다. */
    private var pending: File? = null

    private val ownCode: Int by lazy {
        try { @Suppress("DEPRECATION") act.packageManager.getPackageInfo(act.packageName, 0).versionCode } catch (_: Exception) { 0 }
    }

    /** onResume 마다 불러도 된다 — 10분 안 재시도 금지, 성공한 확인은 6시간 간격, 같은 버전 "나중에" 는 24시간 침묵. */
    fun checkIfDue(c: Conn) {
        val now = System.currentTimeMillis()
        if (busy || ownCode <= 0 || now - lastTryAt < RETRY_MS || now - prefs.getLong("checkedAt", 0) < CHECK_MS) return
        lastTryAt = now
        busy = true
        thread(name = "shell-update-check") {
            val info = try { fetchInfo(c) } catch (e: Exception) {
                // PC 가 꺼져 있는 건 흔한 일 — 진단 소음을 만들지 않고 logcat 만(ShellDiag.info 는 큐에 쌓인다).
                android.util.Log.i(LOG_TAG, "update check: ${e.javaClass.simpleName}"); busy = false; return@thread
            }
            prefs.edit().putLong("checkedAt", System.currentTimeMillis()).apply()
            busy = false
            if (info == null) return@thread
            val snoozed = prefs.getInt("snoozeCode", 0) == info.versionCode && System.currentTimeMillis() < prefs.getLong("snoozeUntil", 0)
            if (!snoozed) ui.post { if (!act.isFinishing && !act.isDestroyed) offer(c, info) }
        }
    }

    /** 설치 허용 설정에서 돌아왔을 때 이어서 설치. */
    fun onResume() {
        val f = pending ?: return
        if (Build.VERSION.SDK_INT >= 26 && !act.packageManager.canRequestPackageInstalls()) return
        pending = null
        install(f)
    }

    private fun fetchInfo(c: Conn): UpdateInfo? {
        val conn = URL(c.origin + "/api/v1/shell/info").openConnection() as HttpURLConnection
        conn.connectTimeout = 3000; conn.readTimeout = 3000; conn.useCaches = false
        conn.setRequestProperty("Authorization", "Bearer ${c.token}")
        conn.setRequestProperty("X-Brise-Shell", ownCode.toString())
        try {
            if (conn.responseCode != 200) return null
            val j = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            if (!j.optBoolean("update_available", false)) return null
            return UpdateInfo(j.getInt("version_code"), j.optString("version_name"), j.optString("sha256"), j.optLong("size_bytes"))
        } finally { conn.disconnect() }
    }

    private fun offer(c: Conn, info: UpdateInfo) {
        AlertDialog.Builder(act)
            .setTitle(R.string.update_title)
            .setMessage(act.getString(R.string.update_body, info.versionName))
            .setPositiveButton(R.string.update_now) { _, _ -> download(c, info) }
            .setNegativeButton(R.string.update_later) { _, _ -> snooze(info) }
            .setOnCancelListener { snooze(info) }
            .show()
    }

    private fun snooze(info: UpdateInfo) {
        prefs.edit().putInt("snoozeCode", info.versionCode).putLong("snoozeUntil", System.currentTimeMillis() + SNOOZE_MS).apply()
    }

    private fun download(c: Conn, info: UpdateInfo) {
        val dlg = AlertDialog.Builder(act).setMessage(act.getString(R.string.update_downloading, 0)).setCancelable(false).show()
        thread(name = "shell-update-download") {
            val result = try {
                val dir = File(act.cacheDir, "updates").apply { mkdirs(); listFiles()?.forEach { it.delete() } }
                val f = File(dir, "brise-update.apk")
                val conn = URL(c.origin + "/api/v1/shell/brise.apk").openConnection() as HttpURLConnection
                conn.connectTimeout = 5000; conn.readTimeout = 15000; conn.useCaches = false
                conn.setRequestProperty("Authorization", "Bearer ${c.token}") // 토큰은 헤더로만 — URL 에 남기지 않는다
                try {
                    if (conn.responseCode != 200) throw IllegalStateException("http ${conn.responseCode}")
                    val md = MessageDigest.getInstance("SHA-256")
                    var got = 0L; var lastPct = -1
                    conn.inputStream.use { inp -> f.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = inp.read(buf); if (n < 0) break
                            out.write(buf, 0, n); md.update(buf, 0, n); got += n
                            val pct = if (info.sizeBytes > 0) (got * 100 / info.sizeBytes).toInt().coerceAtMost(100) else 0
                            if (pct != lastPct) { lastPct = pct; ui.post { dlg.setMessage(act.getString(R.string.update_downloading, pct)) } }
                        }
                    } }
                    val hex = md.digest().joinToString("") { "%02x".format(it) }
                    if (got != info.sizeBytes || !hex.equals(info.sha256, ignoreCase = true)) throw IllegalStateException("size/sha256 mismatch")
                } finally { conn.disconnect() }
                f
            } catch (e: Exception) {
                ShellDiag.warn("update", "download_failed", e.javaClass.simpleName + ": " + (e.message ?: ""))
                null
            }
            ui.post {
                dlg.dismiss()
                if (act.isFinishing || act.isDestroyed) return@post
                if (result == null) message(R.string.update_failed_title, R.string.update_failed_body) else beforeInstall(result)
            }
        }
    }

    private fun beforeInstall(f: File) {
        if (!sameSigner(f)) {
            ShellDiag.warn("update", "signature_differs")
            message(R.string.update_sig_title, R.string.update_sig_body)
            return
        }
        if (Build.VERSION.SDK_INT >= 26 && !act.packageManager.canRequestPackageInstalls()) {
            pending = f
            AlertDialog.Builder(act).setTitle(R.string.update_perm_title).setMessage(R.string.update_perm_body)
                .setPositiveButton(R.string.update_open_settings) { _, _ ->
                    act.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${act.packageName}")))
                }
                .setNegativeButton(R.string.update_later) { _, _ -> pending = null }
                .show()
            return
        }
        install(f)
    }

    private fun install(f: File) {
        try {
            val uri = FileProvider.getUriForFile(act, "${act.packageName}.updates", f)
            act.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            ShellDiag.error("update", "install_intent_failed", e.javaClass.simpleName + ": " + (e.message ?: ""))
            message(R.string.update_failed_title, R.string.update_failed_body)
        }
    }

    /** 내려받은 APK 의 서명이 설치된 앱과 같은가. 다르면 시스템 설치기가 "충돌"로만 말하므로 미리 문구로 안내한다. API 28 미만은 확인 못 함 → true(시스템이 거른다). */
    private fun sameSigner(f: File): Boolean {
        if (Build.VERSION.SDK_INT < 28) return true
        return try {
            val pm = act.packageManager
            val flag = PackageManager.GET_SIGNING_CERTIFICATES
            val mine = pm.getPackageInfo(act.packageName, flag).signingInfo?.apkContentsSigners?.map { it.toCharsString() }?.toSet()
            val theirs = pm.getPackageArchiveInfo(f.path, flag)?.signingInfo?.apkContentsSigners?.map { it.toCharsString() }?.toSet()
            mine == null || theirs == null || mine == theirs // 읽지 못하면 막지 않는다 — 시스템 설치기가 최종 판정
        } catch (_: Exception) { true }
    }

    private fun message(title: Int, body: Int) {
        AlertDialog.Builder(act).setTitle(title).setMessage(body).setPositiveButton(android.R.string.ok, null).show()
    }

    private companion object {
        const val RETRY_MS = 10 * 60_000L
        const val CHECK_MS = 6 * 3_600_000L
        const val SNOOZE_MS = 24 * 3_600_000L
    }
}
