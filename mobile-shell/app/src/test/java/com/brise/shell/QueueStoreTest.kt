package com.brise.shell

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.UUID

class QueueStoreTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun restartDerivesPrefetchFromMetaAndOnlyListsReadableCopies() {
        val cache = ReadCache(temp.root, "")
        assertNull(cache.put("recent:ids", """["stale"]"""))
        assertEquals(listOf("stale"), cache.recentIds())
        assertNull(cache.put("recent:meta", """[{"id":"a"},{"id":"b"},{"id":"c"}]"""))
        assertNull(cache.put("note:a", """{"note":{"id":"a"},"sections":[]}"""))
        assertNull(cache.put("note:b", """{"note":{"id":"wrong"},"sections":[]}"""))
        assertNull(cache.put("note:c", "invalid"))
        val restarted = ReadCache(temp.root, "")
        assertEquals(listOf("a", "b", "c"), restarted.recentIds())
        assertEquals(listOf("a"), restarted.readableNotes(restarted.recentIds()))
        assertTrue(ReadCache(temp.root, "_other").readableNotes(listOf("a")).isEmpty())
    }

    @Test fun failedCacheRenameIsReported() {
        val cache = ReadCache(temp.root, "_test")
        assertNull(cache.put("note:a", "body"))
        val target = temp.root.resolve("readcache_test").listFiles()!!.single()
        assertTrue(target.delete())
        assertTrue(target.mkdir())
        target.resolve("keep").writeText("occupied")
        assertNotNull(cache.put("note:a", "next"))
        assertNull(cache.get("note:a"))
    }

    private fun draft(store: QueueStore, id: String = UUID.randomUUID().toString()): String {
        val note = JSONObject().put("workspaceId", "old").put("folderId", "f").put("title", "hello")
        assertNull(store.put(JSONObject().put("id", id).put("v", 3).put("createdAt", "today").put("note", note)))
        return id
    }

    @Test fun legacyStorageStaysWithFirstPcAndFollowsDeviceId() {
        val legacy = Conn("http", "pc", 123, "/app", "token")
        val a = legacy.copy(deviceId = "a").scoped(legacy) { null }
        assertEquals("", a.scope)
        val b = legacy.copy(deviceId = "b").scoped(a) { null }
        assertNotEquals(a.scope, b.scope)
        val moved = a.copy(host = "other", token = "renewed")
        assertEquals(a.scope, moved.scoped(b) { if (it == a.identity()) a.scope else null }.scope)
        assertEquals(b.scope, b.copy(host = "other").scoped(b) { null }.scope)
        assertNotEquals(a.scope, legacy.copy(token = "other").scoped(legacy) { null }.scope)
    }

    @Test fun retryAfterIncompleteChunkReplacesAttachmentEvenAtCapacity() {
        val q = QueueStore(temp.root, "")
        val id = draft(q)
        val meta = JSONObject().put("name", "test").put("size", 2)
        repeat(QueueStore.MAX_ATTS) { i ->
            assertNull(q.addAtt(id, meta.put("id", "a$i")))
            assertNull(q.attach(id, "a$i", 0, if (i == 0) "YQ==" else "YWI="))
        }
        assertEquals("incomplete:a0", q.seal(id))
        assertNull(q.addAtt(id, meta.put("id", "a0")))
        assertNull(q.attach(id, "a0", 0, "YWI="))
        assertEquals("bad_att_size", q.addAtt(id, meta.put("size", 0)))
        assertNull(q.seal(id))
        assertEquals(QueueStore.MAX_ATTS, q.get(id)!!.getJSONArray("atts").length())
    }

    @Test fun switchSeparatesCacheAndMovesOnlyConfirmedUnstartedItems() {
        val a = QueueStore(temp.root, "")
        val b = QueueStore(temp.root, "_b")
        val unsealed = draft(a)
        val started = draft(a)
        val movable = draft(a)
        val conflict = draft(a)
        draft(b, conflict)
        assertNull(a.addAtt(movable, JSONObject().put("id", "a").put("name", "pic").put("size", 2)))
        assertNull(a.attach(movable, "a", 0, "YWI="))
        for (id in listOf(started, movable, conflict)) assertNull(a.seal(id))
        val shown = a.movableIds()
        a.beginUpload(started)
        a.update(started) { it.put("noteDone", true) }
        val late = draft(a)
        assertNull(a.seal(late))
        assertEquals(1, a.movePending(shown, b))
        assertEquals(setOf(started, unsealed, conflict, late), a.list().map { it.getString("id") }.toSet())
        assertEquals("ab", b.attPath(movable, "a").readText())
        val note = b.beginUpload(movable)!!.getJSONObject("note")
        assertFalse(note.has("workspaceId"))
        assertFalse(note.has("folderId"))
        assertEquals("hello", note.getString("title"))
        assertNull(ReadCache(temp.root, "").put("recent:ids", "private"))
        assertNull(ReadCache(temp.root, "_b").get("recent:ids"))
        assertEquals("private", ReadCache(temp.root, "").get("recent:ids")!!.getString("value"))
    }
}
