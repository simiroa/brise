package com.brise.shell

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

/**
 * 셸 화면 캐시 — PC 가 서빙하는 `/app` 정적 파일의 **마지막으로 받은 사본**(계획 §3.3 "화면 자체는 셸 프록시가 마지막으로 받은 /app 파일을
 * 캐시해 PC 없이 띄운다"). [ProxyServer] 가 업스트림에서 200 을 받을 때마다 [store] 하고, 업스트림에 못 닿으면(연결 실패·타임아웃) [load] 한
 * 사본으로 대신 답한다. **온라인일 땐 언제나 새 응답이 우선**이라 PC 가 앱을 갱신하면 다음 온라인 로드에 바로 따라간다.
 *
 * 대상: GET `/app`, `/app/…` 뿐(쿼리 제외 경로가 키). API 응답은 캐시하지 않는다(읽기용 사본은 [ReadCache] 가 맡는다).
 * 서버가 압축해 주므로(`Content-Encoding`) 바이트는 받은 그대로 두고 인코딩 헤더를 함께 남겨 그대로 되돌려 준다.
 * ponytail: 천장 — 마지막 온라인 세션이 열어 보지 않은 지연 청크는 사본에 없어, 그 화면은 오프라인에서 못 연다.
 * 번들이 청크를 미리 받는 규칙(lib/lazyPreload.ts)이 폰에선 유휴 받기를 안 하므로 실제로 겪으면 `cacheWarm` 으로 청크 목록을 미리 당긴다.
 */
class AppCache private constructor(ctx: Context) {
    companion object {
        const val MAX_FILE_BYTES = 8L * 1024 * 1024
        const val MAX_TOTAL_BYTES = 60L * 1024 * 1024

        @Volatile private var instance: AppCache? = null
        fun shared(ctx: Context): AppCache =
            instance ?: synchronized(this) { instance ?: AppCache(ctx.applicationContext).also { instance = it } }

        /** 캐시 대상 경로인가(쿼리를 뗀 경로). */
        fun cacheable(pathNoQuery: String): Boolean = pathNoQuery == "/app" || pathNoQuery.startsWith("/app/")
    }

    class Entry(val contentType: String, val contentEncoding: String?, val body: ByteArray)

    private val dir = File(ctx.filesDir, "appcache").also { it.mkdirs() }
    private val lock = Any()

    private fun base(path: String): File {
        val h = MessageDigest.getInstance("SHA-1").digest(path.toByteArray()).joinToString("") { "%02x".format(it) }
        return File(dir, h)
    }

    fun store(pathNoQuery: String, contentType: String, contentEncoding: String?, body: ByteArray) {
        if (!cacheable(pathNoQuery) || body.size > MAX_FILE_BYTES) return
        synchronized(lock) {
            try {
                val b = base(pathNoQuery)
                val bin = File(b.path + ".bin"); val tmp = File(b.path + ".tmp")
                tmp.writeBytes(body)
                if (!tmp.renameTo(bin)) { bin.delete(); tmp.renameTo(bin) }
                File(b.path + ".meta").writeText(JSONObject().put("ct", contentType).put("ce", contentEncoding ?: JSONObject.NULL).toString())
                trim()
            } catch (e: Exception) {
                ShellDiag.warn("appcache", "store_failed", e.javaClass.simpleName)
            }
        }
    }

    fun load(pathNoQuery: String): Entry? {
        if (!cacheable(pathNoQuery)) return null
        synchronized(lock) {
            return try {
                val b = base(pathNoQuery)
                val bin = File(b.path + ".bin"); val meta = File(b.path + ".meta")
                if (!bin.exists() || !meta.exists()) return null
                val m = JSONObject(meta.readText())
                Entry(m.optString("ct", "application/octet-stream"), if (m.isNull("ce")) null else m.optString("ce"), bin.readBytes())
            } catch (_: Exception) { null }
        }
    }

    private fun trim() {
        val bins = (dir.listFiles { f -> f.name.endsWith(".bin") } ?: return).sortedBy { it.lastModified() }.toMutableList()
        var total = bins.sumOf { it.length() }
        while (bins.size > 1 && total > MAX_TOTAL_BYTES) {
            val v = bins.removeAt(0)
            total -= v.length()
            v.delete(); File(v.path.removeSuffix(".bin") + ".meta").delete()
        }
    }
}
