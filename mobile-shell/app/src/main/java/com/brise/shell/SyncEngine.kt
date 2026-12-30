package com.brise.shell

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.locks.ReentrantLock

/**
 * **올리는 주체는 셸 하나**(계획 §3.3). 화면은 "지금 올려"([requestFlush])만 요청하고, 앱이 닫혀 있으면 [SyncWorker] 가 같은 [runOnce] 를 부른다.
 * 둘이 동시에 돌아 같은 항목을 두 번 올리지 않게 프로세스 안 락 + `queue/.lock` 파일 락(WorkManager 가 다른 프로세스로 돌 때를 위한 것)을 건다.
 *
 * 한 항목을 올리는 순서(W2 설계 — "반쯤 올라간 노트" 방지):
 *  1. `note_create_queued`(본문 포함, 폰이 만든 id — 서버가 멱등) → 성공하면 `noteDone` 을 **디스크에 먼저 쓴다**.
 *  2. 첨부를 대기열 순서대로 하나씩 `POST /api/v1/notes/{id}/attachments`(`x-upload-id` = 첨부 id) → 하나 올릴 때마다 `done` 을 디스크에 쓴다.
 *  3. 전부 끝나면 항목 디렉터리를 지운다. 중간에 끊기면 항목이 남아 `noteDone`/`done` 부터 이어진다(노트 id 가 같아 둘이 안 생긴다).
 * 오류 분류: 연결 실패·타임아웃·5xx = 일시적(남기고 다음에), 401/403 = 인증(전부 멈춤), 그 밖의 4xx·VALIDATION = 영구(그 항목/첨부를 막힘으로 표시,
 * 자동 재시도 없음 — 사용자가 `queueRetry`/`queueRemove`).
 * ponytail: 천장 — 서버가 첨부를 받은 직후 셸이 죽어 `done` 을 못 쓰고, 재시도가 서버 슬롯(메모리 10분) 밖에서 오면 그 첨부 한 장이 중복될 수 있다.
 * 막으려면 서버 첨부에 client_att_id 열(마이그레이션)이 필요하다.
 */
class SyncEngine private constructor(ctx: Context, val scope: String) {
    companion object {
        private val engines = mutableMapOf<String, SyncEngine>()
        private val exec = Executors.newSingleThreadExecutor { r -> Thread(r, "sync-engine").apply { isDaemon = true } }
        fun shared(ctx: Context, scope: String = ConnStore(ctx).load()?.scope.orEmpty()): SyncEngine =
            synchronized(this) { engines.getOrPut(scope) { SyncEngine(ctx.applicationContext, scope) } }

        const val CLIENT_ID = "shell-android"
        /** 읽기용 사본으로 미리 받아 둘 최근 본 노트 수(계획 §8 열린 질문 5의 지금 안). */
        const val PREFETCH_NOTES = 50
        const val KEY_RECENT_IDS = "recent:ids"
        const val KEY_NOTES_LIST = "notes:list"
        fun noteKey(id: String) = "note:$id"
    }

    private sealed class Out {
        object Ok : Out()
        object Auth : Out()
        class Transient(val why: String) : Out()
        class Permanent(val why: String) : Out()
    }

    internal val store = QueueStore(ctx.filesDir, scope)
    private val connStore = ConnStore(ctx)
    internal val cache = ReadCache(ctx.filesDir, scope)
    private val prefs = ctx.getSharedPreferences("brise_sync" + scope, Context.MODE_PRIVATE)
    private val flushQueued = AtomicBoolean(false)
    private val running = ReentrantLock()

    /** 상태가 바뀔 때마다(항목 진행·연결 여부) 불린다 — 워커 스레드에서도 불리므로 받는 쪽이 UI 스레드로 넘긴다. */
    @Volatile var onChanged: (() -> Unit)? = null

    @Volatile private var reachable: Boolean? = null
    @Volatile private var running_: Boolean = false

    /** 화면이 부르는 "지금 올려" — 이미 줄 서 있으면 합친다. 즉시 돌아온다. */
    fun requestFlush() {
        if (!flushQueued.compareAndSet(false, true)) return
        exec.execute { flushQueued.set(false); runOnce() }
    }

    /** 블로킹. 앱 안 실행기와 [SyncWorker] 가 같이 쓴다. 다른 쪽이 돌고 있으면 아무것도 안 하고 false. */
    fun runOnce(): Boolean {
        if (!running.tryLock()) return false
        var fileLock: java.nio.channels.FileLock? = null
        var raf: RandomAccessFile? = null
        try {
            raf = RandomAccessFile(File(store.root, ".lock"), "rw")
            fileLock = raf.channel.tryLock() ?: return false
            running_ = true; changed()
            val conn = connStore.load() ?: run { reachable = null; return false }
            if (conn.scope != scope) return false
            when (val p = Ping.run(conn)) {
                is PingResult.Ok -> {
                    if (!connStore.acceptPing(conn, p.deviceId)) {
                        prefs.edit().putString("lastError", "device_changed").apply()
                        reachable = false
                        return false
                    }
                    reachable = true
                    prefs.edit().putLong("lastOkAt", System.currentTimeMillis()).apply()
                }
                is PingResult.AuthFail -> { reachable = true; prefs.edit().putString("lastError", "auth").apply(); return false }
                else -> { reachable = false; prefs.edit().putLong("lastTryAt", System.currentTimeMillis()).apply(); ShellDiag.info("sync", "unreachable", p.javaClass.simpleName); return false }
            }
            prefs.edit().remove("lastError").putLong("lastTryAt", System.currentTimeMillis()).apply()
            changed()
            for (item in store.list()) {
                if (connStore.load()?.scope != scope) return false
                if (!item.optBoolean("sealed") || item.has("blocked")) continue
                when (processItem(conn, item)) {
                    is Out.Auth -> { prefs.edit().putString("lastError", "auth").apply(); break }
                    is Out.Transient -> break // PC 가 흔들린다 — 다음 항목도 같은 이유로 실패할 가능성이 높다
                    else -> {}
                }
            }
            if (connStore.load()?.scope == scope) refreshReadCache(conn)
            return true
        } catch (e: Exception) {
            ShellDiag.warn("sync", "run_failed", e.javaClass.simpleName)
            return false
        } finally {
            running_ = false
            try { fileLock?.release() } catch (_: Exception) {}
            try { raf?.close() } catch (_: Exception) {}
            running.unlock()
            changed()
        }
    }

    private fun processItem(conn: Conn, snapshot: JSONObject): Out {
        val id = snapshot.getString("id")
        // 관문: seal 된 항목만(그 사이 화면이 초안으로 되돌렸으면 건너뛴다) + 노트 만들기 시작 표시 — QueueStore.beginUpload
        var item = store.beginUpload(id) ?: return Out.Ok

        if (!item.optBoolean("noteDone")) {
            when (val r = createNote(conn, item)) {
                is Out.Ok -> { store.update(id) { it.put("noteDone", true).remove("lastError") }; changed() }
                is Out.Permanent -> { store.update(id) { it.put("blocked", "note").put("lastError", r.why) }; changed(); return r }
                is Out.Transient -> { store.update(id) { it.put("lastError", r.why) }; return r }
                is Out.Auth -> return r
            }
            item = store.get(id) ?: return Out.Ok
        }

        val atts = item.getJSONArray("atts")
        var failedAny = false
        for (i in 0 until atts.length()) {
            val att = atts.getJSONObject(i)
            val aid = att.getString("id")
            val state = item.getJSONObject("attState").optString(aid, "pending")
            if (state == "done") continue
            if (state == "failed") { failedAny = true; continue }
            when (val r = uploadAtt(conn, id, att)) {
                is Out.Ok -> { store.update(id) { it.getJSONObject("attState").put(aid, "done"); it.remove("lastError") }; changed() }
                is Out.Permanent -> { store.update(id) { it.getJSONObject("attState").put(aid, "failed"); it.put("lastError", r.why) }; changed(); failedAny = true }
                is Out.Transient -> { store.update(id) { it.put("lastError", r.why) }; return r }
                is Out.Auth -> return r
            }
            item = store.get(id) ?: return Out.Ok
        }
        if (failedAny) {
            store.update(id) { it.put("blocked", "att") }
            changed()
            return Out.Permanent("att_failed")
        }
        store.remove(id) // 전부 올렸다
        changed()
        return Out.Ok
    }

    // ---- HTTP ----

    private fun authed(c: HttpURLConnection, token: String) {
        c.setRequestProperty("Authorization", "Bearer $token")
        c.setRequestProperty("X-Brise-Client", CLIENT_ID)
        c.useCaches = false
    }

    private fun classify(code: Int, body: String): Out = when {
        code in 200..299 -> Out.Ok
        code == 401 || code == 403 -> Out.Auth
        code == 408 || code == 429 || code >= 502 -> Out.Transient("http_$code")
        code == 500 -> {
            val appCode = try { JSONObject(body).optString("code") } catch (_: Exception) { "" }
            if (appCode == "VALIDATION" || appCode == "NOT_FOUND") Out.Permanent(appCode.lowercase()) else Out.Transient("http_500")
        }
        else -> Out.Permanent("http_$code")
    }

    private fun createNote(conn: Conn, item: JSONObject): Out {
        val n = item.getJSONObject("note")
        val args = JSONObject().put("id", item.getString("id")).put("created_at", item.getString("createdAt"))
        n.optString("workspaceId").takeIf { it.isNotEmpty() }?.let { args.put("workspace_id", it) }
        n.optString("folderId").takeIf { it.isNotEmpty() }?.let { args.put("folder_id", it) }
        n.optString("title").takeIf { it.isNotEmpty() }?.let { args.put("title", it) }
        // v3: 여러 섹션이면 sections 만(서버가 body_md 와 동시 지정을 거절한다), 아니면 단일 본문.
        if (n.has("sections")) args.put("sections", n.getJSONArray("sections"))
        else if (n.has("bodyMd")) args.put("body_md", n.optString("bodyMd"))
        for ((k, j) in listOf("year" to "year", "month" to "month", "day" to "day")) if (n.has(k) && !n.isNull(k)) args.put(j, n.optLong(k))
        val created = invoke(conn, "note_create_queued", args)
        if (created !is Out.Ok) return created
        // v3+: 적을 때의 위치 — 만든 뒤 대표 지역·좌표로.
        // 노트는 이미 PC 에 만들어졌으므로 위치 영구 실패(Permanent)로 항목을 blocked:"note" 로 막지 않는다
        // (연결 화면에 "노트를 못 올림"으로 오해되고 첨부까지 막힌다) — 진단(ShellDiag.warn)만 남기고 건너뛴다.
        // 일시적 오류(Transient)/인증(Auth)만 위로 올려 다음 동기화 때 재시도한다(note_create_queued 는 멱등).
        // ponytail: 천장 — 노트는 이미 올라갔는데 위치 호출에서 일시 끊김이 나 재시도할 때, 그사이 PC 에서
        // 사용자가 이 노트의 지역·좌표를 바꿨다면 재시도가 PC 변경을 덮을 수 있다. 막으려면 항목에 regionDone
        // 플래그를 두거나 note_create_queued 가 region/lat/lng 를 직접 받도록 확장해야 한다.
        val r = n.optJSONObject("region") ?: return Out.Ok
        val id = item.getString("id")
        val name = r.optString("name").trim()
        if (name.isNotEmpty()) {
            when (val reg = invoke(conn, "note_set_region", JSONObject().put("id", id).put("region", name))) {
                is Out.Ok -> {}
                is Out.Permanent -> ShellDiag.warn("sync", "region_skipped", reg.why)
                is Out.Transient, is Out.Auth -> return reg
            }
        }
        val lat = r.optDouble("lat", Double.NaN)
        val lng = r.optDouble("lng", Double.NaN)
        if (!lat.isNaN() && !lat.isInfinite() && !lng.isNaN() && !lng.isInfinite()) {
            when (val loc = invoke(conn, "note_set_location", JSONObject().put("id", id).put("lat", lat).put("lng", lng))) {
                is Out.Ok -> {}
                is Out.Permanent -> ShellDiag.warn("sync", "location_skipped", loc.why)
                is Out.Transient, is Out.Auth -> return loc
            }
        }
        return Out.Ok
    }

    private fun invoke(conn: Conn, cmd: String, args: JSONObject): Out {
        val body = JSONObject().put("cmd", cmd).put("args", args).toString().toByteArray(Charsets.UTF_8)
        return try {
            val c = URL(conn.origin + "/api/v1/invoke").openConnection() as HttpURLConnection
            try {
                authed(c, conn.token)
                c.requestMethod = "POST"; c.doOutput = true
                c.connectTimeout = 6_000; c.readTimeout = 30_000
                c.setRequestProperty("Content-Type", "application/json")
                c.setFixedLengthStreamingMode(body.size)
                c.outputStream.use { it.write(body) }
                val code = c.responseCode
                val text = (if (code >= 400) c.errorStream else c.inputStream)?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
                classify(code, text)
            } finally { c.disconnect() }
        } catch (e: Exception) { Out.Transient(e.javaClass.simpleName) }
    }

    private fun uploadAtt(conn: Conn, noteId: String, att: JSONObject): Out {
        val file = store.attPath(noteId, att.getString("id"))
        if (!file.exists() || file.length() != att.optLong("size")) return Out.Permanent("att_missing")
        val q = StringBuilder("filename=").append(Uri.encode(att.getString("name")))
        if (att.has("recordedAt")) q.append("&recorded_at=").append(Uri.encode(att.optString("recordedAt")))
        if (att.has("lat") && att.has("lng")) q.append("&lat=").append(att.optDouble("lat")).append("&lng=").append(att.optDouble("lng"))
        return try {
            val c = URL(conn.origin + "/api/v1/notes/$noteId/attachments?$q").openConnection() as HttpURLConnection
            try {
                authed(c, conn.token)
                c.requestMethod = "POST"; c.doOutput = true
                c.connectTimeout = 6_000; c.readTimeout = 150_000
                c.setRequestProperty("Content-Type", att.optString("mime", "application/octet-stream"))
                c.setRequestProperty("x-upload-id", att.getString("id"))
                c.setFixedLengthStreamingMode(file.length())
                FileInputStream(file).use { input -> c.outputStream.use { input.copyTo(it, 16384) } }
                val code = c.responseCode
                val text = (if (code >= 400) c.errorStream else c.inputStream)?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
                if (code == 413) Out.Permanent("too_large") else classify(code, text)
            } finally { c.disconnect() }
        } catch (e: Exception) { Out.Transient(e.javaClass.simpleName) }
    }

    // ---- 읽기용 사본 미리 받기 ----

    /** 최근 목록과, 화면이 `recent:ids` 로 알려 준 최근 본 노트를 [ReadCache] 에 받아 둔다(실패는 조용히 — 사본일 뿐이다). */
    private fun refreshReadCache(conn: Conn) {
        try {
            val list = getText(conn, conn.origin + "/api/v1/notes")
            if (list != null) cache.put(KEY_NOTES_LIST, list)?.let { ShellDiag.warn("sync", "prefetch_list_failed", it) }
            for (nid in cache.recentIds().take(PREFETCH_NOTES)) {
                if (connStore.load()?.scope != scope) return
                if (!Regex("^[0-9a-fA-F-]{36}$").matches(nid)) continue
                val detail = invokeText(conn, "note_get", JSONObject().put("id", nid)) ?: continue
                cache.put(noteKey(nid), detail)?.let { ShellDiag.warn("sync", "prefetch_note_failed", it) }
            }
        } catch (e: Exception) {
            ShellDiag.warn("sync", "prefetch_failed", e.javaClass.simpleName)
        }
    }

    private fun getText(conn: Conn, url: String): String? = try {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            authed(c, conn.token); c.connectTimeout = 6_000; c.readTimeout = 30_000
            if (c.responseCode == 200) c.inputStream.use { it.readBytes().toString(Charsets.UTF_8) } else null
        } finally { c.disconnect() }
    } catch (_: Exception) { null }

    private fun invokeText(conn: Conn, cmd: String, args: JSONObject): String? = try {
        val body = JSONObject().put("cmd", cmd).put("args", args).toString().toByteArray(Charsets.UTF_8)
        val c = URL(conn.origin + "/api/v1/invoke").openConnection() as HttpURLConnection
        try {
            authed(c, conn.token); c.requestMethod = "POST"; c.doOutput = true
            c.connectTimeout = 6_000; c.readTimeout = 30_000
            c.setRequestProperty("Content-Type", "application/json")
            c.setFixedLengthStreamingMode(body.size)
            c.outputStream.use { it.write(body) }
            if (c.responseCode == 200) c.inputStream.use { it.readBytes().toString(Charsets.UTF_8) } else null
        } finally { c.disconnect() }
    } catch (_: Exception) { null }

    // ---- 상태(화면) ----

    private fun changed() { try { onChanged?.invoke() } catch (_: Exception) {} }

    fun deviceChanged(): Boolean = prefs.getString("lastError", null) == "device_changed"

    /** `queueStatus` 응답 — 화면의 상태줄·연결 화면이 이 하나만 본다. */
    fun status(): JSONObject {
        val items = store.list().filter { it.optBoolean("sealed") }
        val stuck = items.count { it.has("blocked") }
        return JSONObject()
            .put("ok", true)
            .put("pending", items.size - stuck)
            .put("stuck", stuck)
            .put("hasConn", connStore.load() != null)
            .put("reachable", reachable ?: JSONObject.NULL)
            .put("running", running_)
            .put("lastOkAt", prefs.getLong("lastOkAt", 0L))
            .put("lastTryAt", prefs.getLong("lastTryAt", 0L))
            .put("lastError", prefs.getString("lastError", null) ?: JSONObject.NULL)
    }

    /** `queueList` 응답용 요약 — 본문·첨부 바이트는 싣지 않는다. */
    fun summaries(): JSONArray {
        val out = JSONArray()
        for (it in store.list()) {
            if (!it.optBoolean("sealed")) continue
            val atts = it.getJSONArray("atts")
            val st = it.getJSONObject("attState")
            var done = 0
            for (i in 0 until atts.length()) if (st.optString(atts.getJSONObject(i).getString("id")) == "done") done++
            out.put(
                JSONObject()
                    .put("id", it.getString("id"))
                    .put("title", it.getJSONObject("note").optString("title"))
                    .put("createdAt", it.getString("createdAt"))
                    .put("noteDone", it.optBoolean("noteDone"))
                    .put("attTotal", atts.length()).put("attDone", done)
                    .put("blocked", it.optString("blocked").ifEmpty { JSONObject.NULL })
                    .put("lastError", it.optString("lastError").ifEmpty { JSONObject.NULL })
                    .put("tries", it.optInt("tries")),
            )
        }
        return out
    }

    /** 막힘 해제 — 실패한 첨부·노트를 다시 시도 대상으로. */
    fun retry(id: String): Boolean {
        val ok = store.update(id) { item ->
            item.remove("blocked"); item.remove("lastError")
            val st = item.getJSONObject("attState")
            for (k in st.keys().asSequence().toList()) if (st.optString(k) == "failed") st.put(k, "pending")
        }
        if (ok) { changed(); requestFlush() }
        return ok
    }
}
