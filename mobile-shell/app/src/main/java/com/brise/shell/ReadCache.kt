package com.brise.shell

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.File
import java.security.MessageDigest

/**
 * 읽기용 사본 저장소(docs/PLAN-2026-11-28-mobile-restart.md §3.3) — PC 가 안 닿을 때 "최근에 본 것"을 읽기 전용으로 보여 주기 위한 키-값.
 * 화면이 브리지(`cachePut`/`cacheGet`/`cacheKeys`)로 넣고 읽고, 백그라운드 작업([SyncEngine.refreshReadCache])도 같은 곳에 미리 받아 둔다.
 *
 * 한 키 = 파일 하나(`readcache/<sha1(key)>.json` = `{key, savedAt, value}`). **원본이 아니다** — 쓰기는 이 사본에 하지 않는다.
 * 상한: 항목 수 [MAX_ENTRIES](계획 §8 "최근 본 50개" + 목록·id 목록 몫)·총 [MAX_TOTAL_BYTES] — 넘으면 가장 오래된 것부터 지운다.
 * ponytail: 용량 계산은 put 때마다 디렉터리를 훑는다(항목 수가 작아 충분). 항목이 수천이 되면 인덱스 파일로 바꾼다.
 */
class ReadCache internal constructor(filesDir: File, scope: String) {
    companion object {
        const val MAX_ENTRIES = 120
        const val MAX_TOTAL_BYTES = 40L * 1024 * 1024
        const val MAX_VALUE_CHARS = 2_000_000
        private val KEY_RE = Regex("^[A-Za-z0-9:_.\\-]{1,128}$")
    }

    private val dir = File(filesDir, "readcache" + scope).also { it.mkdirs() }
    private val lock = Any()

    private fun file(key: String): File {
        val h = MessageDigest.getInstance("SHA-1").digest(key.toByteArray()).joinToString("") { "%02x".format(it) }
        return File(dir, "$h.json")
    }

    /** @return 오류 코드(없으면 null) */
    fun put(key: String, value: String): String? = synchronized(lock) {
        if (!KEY_RE.matches(key)) return "bad_key"
        if (value.length > MAX_VALUE_CHARS) return "too_large"
        val f = file(key)
        val tmp = File(dir, f.name + ".tmp")
        try {
            tmp.writeText(JSONObject().put("key", key).put("savedAt", System.currentTimeMillis()).put("value", value).toString())
            // Same-directory rename replaces the old copy atomically on Android.
            if (!tmp.renameTo(f)) return "rename_failed"
            trim()
            if (f.isFile) null else "evicted"
        } catch (_: IOException) {
            "write_failed"
        } finally {
            tmp.delete()
        }
    }

    // recent:ids is a compatibility mirror. A failed mirror write must not leave prefetch on an old list.
    fun recentIds(): List<String> = synchronized(lock) {
        val meta = get("recent:meta")?.optString("value")
        val raw = meta ?: get("recent:ids")?.optString("value") ?: return emptyList()
        val rows = try { JSONArray(raw) } catch (_: Exception) { return emptyList() }
        (0 until rows.length()).mapNotNull { i ->
            if (meta != null) rows.optJSONObject(i)?.optString("id") else rows.optString(i)
        }.filter { it.isNotBlank() }.distinct().take(50)
    }

    /** Avoid sending up to 40 MB across the WebView bridge just to verify offline availability. */
    fun readableNotes(ids: List<String>): List<String> = synchronized(lock) {
        ids.take(50).filter { id ->
            val entry = get("note:$id") ?: return@filter false
            val detail = try { JSONObject(entry.optString("value")) } catch (_: Exception) { return@filter false }
            detail.optJSONObject("note")?.optString("id") == id && detail.optJSONArray("sections") != null
        }
    }

    /** @return {value, savedAt} 또는 null */
    fun get(key: String): JSONObject? = synchronized(lock) {
        if (!KEY_RE.matches(key)) return null
        read(file(key))
    }

    /** prefix 로 시작하는 키 — 최근 저장한 것부터. */
    fun keys(prefix: String): List<JSONObject> = synchronized(lock) {
        (dir.listFiles { f -> f.name.endsWith(".json") } ?: emptyArray())
            .mapNotNull { read(it) }
            .filter { it.optString("key").startsWith(prefix) }
            .sortedByDescending { it.optLong("savedAt") }
            .map { JSONObject().put("key", it.optString("key")).put("savedAt", it.optLong("savedAt")) }
    }

    private fun read(f: File): JSONObject? = try {
        if (f.exists()) JSONObject(f.readText()) else null
    } catch (_: Exception) { null }

    private fun trim() {
        val protected = setOf(file("recent:meta"), file("recent:ids"))
        val files = (dir.listFiles { f -> f.name.endsWith(".json") } ?: return).sortedBy { if (it in protected) Long.MAX_VALUE else it.lastModified() }.toMutableList()
        var total = files.sumOf { it.length() }
        while (files.isNotEmpty() && (files.size > MAX_ENTRIES || total > MAX_TOTAL_BYTES)) {
            val victim = files.removeAt(0)
            val bytes = victim.length()
            if (victim.delete()) total -= bytes
        }
    }
}
