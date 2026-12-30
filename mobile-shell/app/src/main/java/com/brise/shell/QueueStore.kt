package com.brise.shell

import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * 보낼 것 대기열의 **디스크 저장소**(docs/PLAN-2026-11-28-mobile-restart.md §3.3 · W2 설계).
 *
 * 왜 웹 저장소가 아니라 여기인가: 백그라운드 작업(WorkManager)은 웹뷰 없이 돌아서 IndexedDB 를 못 읽고, 프록시 포트가 밀려
 * origin 이 바뀌면(셸 계획 §3.2 한계 ③) 웹 저장소가 통째로 사라진다. 화면은 브리지(`ShellBridge`)로 넣고 읽는다.
 *
 * 디스크 배치: `filesDir/queue/<noteId>/item.json` + `att/<attId>`(첨부 바이트). 항목 id = 노트 id(UUIDv4, 폰이 만든다 — 서버
 * `note_create_queued` 의 멱등 키). 디렉터리 이름에 쓰이므로 **UUID 모양만** 받는다(경로 이탈 방지).
 *
 * 항목 스키마 v1 — 웹 `src/mobile/syncQueue.ts::QueueItemV1` 과 같은 JSON:
 * ```
 * { v:3, id, createdAt(RFC3339),
 *   note:{ workspaceId?(v2), folderId?, title?, bodyMd? | sections?(v3: [{kind,title?,body}]), year?, month?, day? },
 *   atts:[{ id, name, mime, size, recordedAt?, lat?, lng? }],
 *   // ↓ 셸이 채우는 진행 상태(웹이 넣어도 무시한다)
 *   sealed, noteDone, attState:{ <attId>: "pending|done|failed" }, blocked?, tries, lastError?, lastTryAt? }
 * ```
 * 쓰기 순서: `put`(메타) → `attach`(첨부 바이트, 청크) → `seal`(첨부가 다 왔는지 확인) — **seal 된 항목만** 올린다. 그래서 화면이
 * 도중에 죽어도 반쪽 항목이 PC 로 나가지 않는다. 진행 상태는 한 걸음마다 [update] 로 디스크에 원자적으로 쓴다.
 */
class QueueStore internal constructor(filesDir: File, private val scope: String) {
    companion object {
        /** v2: `note.workspaceId`(적을 때의 노트북). v3(W3b): `note.sections`(여러 섹션 — bodyMd 와 같이 오지 않는다). v1·v2 항목(필드 없음)도 받는다. */
        const val VERSION = 3
        /** 서버 첨부 상한(ATTACHMENT_UPLOAD_MAX_BYTES)과 같다 — 넘으면 처음부터 받지 않는다. */
        const val MAX_ATT_BYTES = 25L * 1024 * 1024
        const val MAX_ATTS = 20
        const val MAX_META_CHARS = 2_000_000
        private val ID_RE = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
        private val ATT_ID_RE = Regex("^[A-Za-z0-9-]{1,64}$")
        private val lock = Any() // PC 간 항목 이동도 beginUpload와 같은 잠금을 쓴다.
    }

    val root: File = File(filesDir, "queue" + scope).also { it.mkdirs() }

    private fun dir(id: String) = File(root, id)
    private fun itemFile(id: String) = File(dir(id), "item.json")
    private fun attFile(id: String, attId: String) = File(File(dir(id), "att"), attId)

    // ---- 쓰기 경로(화면 → 셸) ----

    /** 메타를 받는다. 이미 seal 된 같은 id 면 건드리지 않고 ok(재시도 멱등). @return 오류 코드(없으면 null) */
    fun put(meta: JSONObject): String? = synchronized(lock) {
        val id = meta.optString("id")
        if (!ID_RE.matches(id)) return "bad_id"
        if (meta.optInt("v", 0) !in 1..VERSION) return "bad_version"
        if (meta.optString("createdAt").isBlank()) return "bad_created_at"
        val note = meta.optJSONObject("note") ?: return "bad_note"
        val atts = meta.optJSONArray("atts") ?: JSONArray()
        if (atts.length() > MAX_ATTS) return "too_many_atts"
        val seen = HashSet<String>()
        val cleanAtts = JSONArray()
        for (i in 0 until atts.length()) {
            val a = atts.optJSONObject(i) ?: return "bad_att"
            val aid = a.optString("id")
            if (!ATT_ID_RE.matches(aid) || !seen.add(aid)) return "bad_att_id"
            val size = a.optLong("size", -1)
            if (size <= 0) return "bad_att_size"
            if (size > MAX_ATT_BYTES) return "att_too_large"
            val name = a.optString("name").trim()
            if (name.isEmpty()) return "bad_att_name"
            cleanAtts.put(JSONObject().put("id", aid).put("name", name).put("mime", a.optString("mime", "application/octet-stream")).put("size", size).also {
                if (a.has("recordedAt")) it.put("recordedAt", a.optString("recordedAt"))
                if (a.has("lat") && a.has("lng")) it.put("lat", a.optDouble("lat")).put("lng", a.optDouble("lng"))
            })
        }
        val existing = readItem(id)
        if (existing != null && existing.optBoolean("sealed")) return null
        if (meta.toString().length > MAX_META_CHARS) return "too_large"
        // 이전 시도의 반쪽 첨부가 남아 있으면 비운다(같은 id 로 다시 put = 처음부터).
        File(dir(id), "att").deleteRecursively()
        File(dir(id), "att").mkdirs()
        val item = JSONObject()
            .put("v", meta.optInt("v", VERSION)).put("id", id).put("createdAt", meta.optString("createdAt"))
            .put("note", note).put("atts", cleanAtts)
            .put("sealed", false).put("noteDone", false).put("attState", JSONObject()).put("tries", 0)
        writeItem(id, item)
        null
    }

    /** 첨부 바이트 청크. `offset` 이 지금까지 받은 길이와 같아야 한다(재전송 멱등·순서 보장). @return 오류 코드 */
    fun attach(id: String, attId: String, offset: Long, dataB64: String): String? = synchronized(lock) {
        if (!ID_RE.matches(id) || !ATT_ID_RE.matches(attId)) return "bad_id"
        val item = readItem(id) ?: return "no_item"
        if (item.optBoolean("sealed")) return "sealed"
        val att = findAtt(item, attId) ?: return "no_att"
        val bytes = try { Base64.getDecoder().decode(dataB64) } catch (_: IllegalArgumentException) { return "bad_data" }
        val f = attFile(id, attId)
        f.parentFile?.mkdirs()
        val have = if (f.exists()) f.length() else 0L
        if (offset != have) return "bad_offset:$have"
        if (have + bytes.size > att.optLong("size")) return "att_overflow"
        RandomAccessFile(f, "rw").use { it.seek(offset); it.write(bytes) }
        null
    }

    /** 첨부가 전부 선언한 크기로 왔는지 확인하고 올리기 대상으로 만든다. @return 오류 코드 */
    fun seal(id: String): String? = synchronized(lock) {
        if (!ID_RE.matches(id)) return "bad_id"
        val item = readItem(id) ?: return "no_item"
        if (item.optBoolean("sealed")) return null
        val atts = item.getJSONArray("atts")
        for (i in 0 until atts.length()) {
            val a = atts.getJSONObject(i)
            val f = attFile(id, a.getString("id"))
            if (!f.exists() || f.length() != a.optLong("size")) return "incomplete:${a.getString("id")}"
        }
        item.put("sealed", true)
        writeItem(id, item)
        null
    }

    // ---- 초안 ↔ 올리기 경계(W3, 계획서 W3 설계) ----
    // 쓰는 중인 항목은 seal 전 = 초안(올리지 않는다). 화면이 나가며 seal 하면 올리기 대상이 된다. 올라가기 전에 다시 열면 초안으로 돌아간다.
    // 한 번이라도 노트 만들기를 시도한 항목(`noteStarted`)은 서버가 받았는지 알 수 없으므로 더는 고치지 않는다(이후 고침은 서버 저장 경로).

    /** 초안(seal 전) 목록 — 화면이 열릴 때 이어 쓸 것을 복구한다. */
    fun drafts(): List<JSONObject> = list().filter { !it.optBoolean("sealed") }

    /** 초안에 첨부 하나를 더한다(메타만 — 바이트는 `attach` 청크로). 같은 id 가 이미 있으면 처음부터 다시 받는다. @return 오류 코드 */
    fun addAtt(id: String, att: JSONObject): String? = synchronized(lock) {
        if (!ID_RE.matches(id)) return "bad_id"
        val item = readItem(id) ?: return "no_item"
        if (item.optBoolean("sealed")) return "sealed"
        val atts = item.optJSONArray("atts") ?: JSONArray()
        val aid = att.optString("id")
        if (!ATT_ID_RE.matches(aid)) return "bad_att_id"
        val size = att.optLong("size", -1)
        if (size <= 0) return "bad_att_size"
        if (size > MAX_ATT_BYTES) return "att_too_large"
        val name = att.optString("name").trim()
        if (name.isEmpty()) return "bad_att_name"
        val clean = JSONObject().put("id", aid).put("name", name).put("mime", att.optString("mime", "application/octet-stream")).put("size", size)
        if (att.has("recordedAt")) clean.put("recordedAt", att.optString("recordedAt"))
        if (att.has("lat") && att.has("lng")) clean.put("lat", att.optDouble("lat")).put("lng", att.optDouble("lng"))
        val next = JSONArray()
        for (i in 0 until atts.length()) if (atts.getJSONObject(i).optString("id") != aid) next.put(atts.getJSONObject(i))
        if (next.length() >= MAX_ATTS) return "too_many_atts"
        next.put(clean)
        attFile(id, aid).delete()
        item.put("atts", next)
        writeItem(id, item)
        null
    }

    /** 초안에서 첨부 하나를 뺀다(바이트도 지운다). */
    fun dropAtt(id: String, attId: String): String? = synchronized(lock) {
        if (!ID_RE.matches(id) || !ATT_ID_RE.matches(attId)) return "bad_id"
        val item = readItem(id) ?: return "no_item"
        if (item.optBoolean("sealed")) return "sealed"
        val atts = item.optJSONArray("atts") ?: JSONArray()
        val next = JSONArray()
        for (i in 0 until atts.length()) if (atts.getJSONObject(i).optString("id") != attId) next.put(atts.getJSONObject(i))
        item.put("atts", next)
        attFile(id, attId).delete()
        writeItem(id, item)
        null
    }

    /** 초안의 노트 필드만 바꾼다(첨부는 그대로) — 쓰는 중 자동 저장이 매번 첨부 바이트를 다시 보내지 않게. @return 오류 코드 */
    fun editNote(id: String, note: JSONObject): String? = synchronized(lock) {
        if (!ID_RE.matches(id)) return "bad_id"
        val item = readItem(id) ?: return "no_item"
        if (item.optBoolean("sealed")) return "sealed"
        if (note.toString().length > MAX_META_CHARS) return "too_large"
        item.put("note", note)
        writeItem(id, item)
        null
    }

    /** 올리기 전 항목을 초안으로 되돌린다. @return (항목, 오류 코드) — 이미 올리기를 시작했으면 `already_uploading`. */
    fun reopen(id: String): Pair<JSONObject?, String?> = synchronized(lock) {
        if (!ID_RE.matches(id)) return@synchronized null to "bad_id"
        val item = readItem(id) ?: return@synchronized null to "no_item"
        if (item.optBoolean("noteStarted") || item.optBoolean("noteDone")) return@synchronized null to "already_uploading"
        item.put("sealed", false).remove("blocked")
        writeItem(id, item)
        item to null
    }

    /**
     * 올리기 시작 관문 — **seal 된 항목만**, 그리고 노트 만들기 전이면 `noteStarted` 를 같은 잠금 안에서 표시한다.
     * [reopen] 과 같은 잠금이라 "엔진이 막 읽은 낡은 목록" 때문에 초안이 올라가거나 올라가는 도중 고쳐지는 일이 없다.
     */
    fun beginUpload(id: String): JSONObject? = synchronized(lock) {
        val item = readItem(id) ?: return@synchronized null
        if (!item.optBoolean("sealed")) return@synchronized null
        item.put("tries", item.optInt("tries") + 1).put("lastTryAt", System.currentTimeMillis())
        if (!item.optBoolean("noteDone")) item.put("noteStarted", true)
        writeItem(id, item)
        item
    }

    // ---- 읽기·진행 상태(엔진 · 화면) ----

    fun get(id: String): JSONObject? = synchronized(lock) { if (ID_RE.matches(id)) readItem(id) else null }

    /** 오래된 것부터. 깨진 항목(읽을 수 없는 item.json)은 건너뛴다. */
    fun list(): List<JSONObject> = synchronized(lock) {
        (root.listFiles { f -> f.isDirectory && ID_RE.matches(f.name) } ?: emptyArray())
            .mapNotNull { readItem(it.name) }
            .sortedBy { it.optString("createdAt") }
    }

    /** 진행 상태 갱신 — 읽고 → 바꾸고 → 원자적으로 쓴다. 항목이 사라졌으면 false. */
    fun update(id: String, mutate: (JSONObject) -> Unit): Boolean = synchronized(lock) {
        val item = readItem(id) ?: return false
        mutate(item)
        writeItem(id, item)
        true
    }

    private fun movable(item: JSONObject) = item.optBoolean("sealed") &&
        !item.optBoolean("noteStarted") && !item.optBoolean("noteDone") &&
        item.optInt("tries") == 0 && !item.has("blocked")

    fun movableIds(): List<String> = list().filter(::movable).map { it.getString("id") }

    /** 확인 창에 포함됐고 여전히 전송 전인 항목만 디렉터리째 이동한다. 충돌·실패 시 원본을 남긴다. */
    fun movePending(ids: List<String>, target: QueueStore): Int = synchronized(lock) {
        ids.count { id ->
            if (!ID_RE.matches(id) || target.dir(id).exists()) return@count false
            val item = readItem(id) ?: return@count false
            if (!movable(item)) return@count false
            try {
                // 이동 직전 종료돼도 원래 PC에서는 폴더를 유지한다.
                File(dir(id), ".destination").writeText(target.scope)
                Files.move(dir(id).toPath(), target.dir(id).toPath(), StandardCopyOption.ATOMIC_MOVE)
                true
            } catch (_: Exception) { false }
        }
    }

    fun attPath(id: String, attId: String): File = attFile(id, attId)

    fun remove(id: String): Boolean = synchronized(lock) {
        if (!ID_RE.matches(id)) return false
        dir(id).deleteRecursively()
    }

    private fun findAtt(item: JSONObject, attId: String): JSONObject? {
        val atts = item.optJSONArray("atts") ?: return null
        for (i in 0 until atts.length()) if (atts.getJSONObject(i).optString("id") == attId) return atts.getJSONObject(i)
        return null
    }

    private fun readItem(id: String): JSONObject? = try {
        val f = itemFile(id)
        if (f.exists()) JSONObject(f.readText()).also { item ->
            val dest = File(dir(id), ".destination")
            if (dest.exists() && dest.readText() == scope) {
                // 노트북과 폴더 ID는 다른 PC에서 유효하지 않다.
                item.getJSONObject("note").apply { remove("workspaceId"); remove("folderId") }
            }
        } else null
    } catch (e: Exception) {
        ShellDiag.warn("queue", "item_unreadable", e.javaClass.simpleName)
        null
    }

    /** tmp 에 쓰고 교체 — 쓰는 도중 프로세스가 죽어도 이전 item.json 이 남는다. */
    private fun writeItem(id: String, item: JSONObject) {
        val d = dir(id); d.mkdirs()
        val tmp = File(d, "item.json.tmp")
        tmp.writeText(item.toString())
        Files.move(tmp.toPath(), itemFile(id).toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        File(d, ".destination").delete()
    }
}
