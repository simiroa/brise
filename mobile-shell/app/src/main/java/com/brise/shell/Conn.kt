package com.brise.shell

import android.content.Context
import android.net.Uri
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import org.json.JSONObject

/**
 * 저장되는 연결 정보. 사용자가 PC 설정 > 연결에서 복사한 주소(`http://<ip>:<port>/app?token=...`)를 분해한 것.
 * 토큰은 [pathQuery] 에 넣지 않고 따로 둔다 — 로그·화면에 URL 을 찍을 때 실수로 새지 않게.
 */
data class Conn(val scheme: String, val host: String, val port: Int, val pathQuery: String, val token: String, val scope: String = "", val deviceId: String = "") {
    /** 서버가 기기 ID를 주지 않는 구버전에서는 연결별로 분리한다. */
    fun identity(id: String = deviceId): String {
        val value = if (id.isBlank()) "conn:$origin:$token" else "pc:$id"
        return MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }
    }

    /** 첫 PC는 기존 디렉터리를 쓴다. 같은 PC가 주소를 바꿔도 이미 연결했던 저장소를 찾는다. */
    internal fun scoped(previous: Conn?, known: (String) -> String?): Conn {
        val key = identity()
        val resolved = when {
            previous == null -> ""
            previous.identity() == key -> previous.scope
            previous.deviceId.isBlank() && previous.origin == origin && previous.token == token -> previous.scope
            else -> known(key) ?: "_$key"
        }
        return copy(scope = resolved)
    }

    /** PC 서버 origin (프록시 업스트림). */
    val origin: String get() = "$scheme://${if (host.contains(':')) "[$host]" else host}:$port"

    /** 프록시 origin 위에서 열 URL: 저장된 path/query + 토큰(웹 UI 가 sessionStorage 에 옮기고 주소창에서 지움). */
    fun localUrl(proxyPort: Int): String {
        val sep = if (pathQuery.contains('?')) "&" else "?"
        return "http://localhost:$proxyPort$pathQuery${sep}token=${Uri.encode(token)}"
    }

    /** 화면 표시용 요약: origin + 경로(쿼리·토큰 제외). "토큰 있음" 표시는 호출 쪽 문구(setup_parsed)가 맡는다. */
    fun summary(): String = "$origin${pathQuery.substringBefore('?')}"
}

sealed class ParseResult {
    data class Ok(val conn: Conn) : ParseResult()
    data class Fail(val reasonRes: Int) : ParseResult()
}

object ConnParser {
    fun parse(rawIn: String): ParseResult {
        val raw = rawIn.trim()
        if (raw.isEmpty()) return ParseResult.Fail(R.string.err_empty)
        val u = try { Uri.parse(raw) } catch (_: Exception) { return ParseResult.Fail(R.string.err_scheme) }
        val scheme = u.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return ParseResult.Fail(R.string.err_scheme)
        val host = u.host?.takeIf { it.isNotBlank() } ?: return ParseResult.Fail(R.string.err_no_host)
        val port = if (u.port > 0) u.port else if (scheme == "https") 443 else 80
        val token = u.getQueryParameter("token")?.takeIf { it.isNotBlank() } ?: return ParseResult.Fail(R.string.err_no_token)
        // /connect 는 PC 의 안내 페이지 — 저장은 웹 클라이언트(/app)로 정규화한다.
        val path = u.encodedPath?.takeIf { it.isNotEmpty() && it != "/" && it != "/connect" && it != "/connect/" } ?: "/app"
        val rest = (u.encodedQuery ?: "").split('&').filter { it.isNotEmpty() && !it.startsWith("token=") }
        val pathQuery = if (rest.isEmpty()) path else path + "?" + rest.joinToString("&")
        return ParseResult.Ok(Conn(scheme, host, port, pathQuery, token))
    }

    /** `brise://connect?u=<스킴 포함 origin>&t=<토큰>` → 같은 규칙([parse])으로 `<origin>/app?token=` 를 분해. 딥링크가 아니면 null. */
    fun parseDeepLink(raw: String): ParseResult? {
        val u = try { Uri.parse(raw.trim()) } catch (_: Exception) { return null }
        if (u.scheme?.lowercase() != "brise" || u.host?.lowercase() != "connect") return null
        val origin = u.getQueryParameter("u")?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() } ?: return ParseResult.Fail(R.string.err_scheme)
        val token = u.getQueryParameter("t")?.takeIf { it.isNotBlank() } ?: return ParseResult.Fail(R.string.err_no_token)
        // u 에 경로·쿼리가 끼어 있어도 origin 만 쓴다 — 아래 parse 가 http(s)·호스트를 검증한다.
        val o = try { Uri.parse(origin) } catch (_: Exception) { return ParseResult.Fail(R.string.err_scheme) }
        val base = if (o.scheme != null && o.authority != null) "${o.scheme}://${o.encodedAuthority}" else origin
        return parse("$base/app?token=" + Uri.encode(token))
    }

    /** 클립보드 텍스트가 우리 주소 모양(`http(s)://…/(app|connect)?…token=…`)일 때만 분해해 돌려준다. 아니면 null(무시). */
    fun parseClipboard(text: String?): Conn? {
        val s = text?.trim() ?: return null
        if (s.length > 2048 || !CLIP_RE.containsMatchIn(s)) return null
        return (parse(s) as? ParseResult.Ok)?.conn
    }

    private val CLIP_RE = Regex("""^https?://[^\s/?#]+/(app|connect)\?(\S*&)?token=\S+$""", RegexOption.IGNORE_CASE)

    /** 100.64.0.0/10(Tailscale CGNAT) · localhost · *.ts.net(MagicDNS) 이면 true. 아니면 저장 전 경고(차단 아님). */
    fun isExpectedHost(host: String): Boolean {
        val h = host.lowercase()
        if (h == "localhost" || h == "127.0.0.1" || h == "::1" || h.endsWith(".ts.net")) return true
        val p = h.split('.')
        if (p.size != 4) return false
        val n = p.map { it.toIntOrNull() ?: return false }
        return n[0] == 100 && n[1] in 64..127
    }
}

/**
 * ponytail: 앱 비공개 SharedPreferences(다른 앱은 못 읽음, allowBackup=false). 루팅·디버그 빌드의 `run-as` 로는 읽힌다.
 * EncryptedSharedPreferences(androidx.security-crypto)는 deprecated 라 들이지 않았다 — 천장을 올리려면
 * AndroidKeyStore 로 AES-GCM 키를 만들어 토큰만 암호화해 저장하는 방식으로 교체(저장 형식은 이 클래스 안에 갇혀 있음).
 */
class ConnStore(ctx: Context) {
    private val p = ctx.getSharedPreferences("brise_conn", Context.MODE_PRIVATE)

    private companion object { val lock = Any() }

    fun load(): Conn? = synchronized(lock) {
        val token = p.getString("token", null) ?: return null
        return Conn(
            p.getString("scheme", null) ?: return null,
            p.getString("host", null) ?: return null,
            p.getInt("port", -1).takeIf { it > 0 } ?: return null,
            p.getString("pathQuery", "/app") ?: "/app",
            token, p.getString("scope", "") ?: "", p.getString("deviceId", "") ?: "",
        )
    }

    // 처음 사용하던 PC는 기존 디렉터리를 계속 사용한다. 기기 ID를 늦게 확인해도 파일 이동은 없다.
    fun resolve(c: Conn, deviceId: String): Conn = synchronized(lock) {
        c.copy(deviceId = deviceId).scoped(load()) { key -> p.getString("pc_$key", null) }
    }

    fun acceptPing(c: Conn, deviceId: String): Boolean = synchronized(lock) {
        if (load() != c) return false
        if (c.deviceId.isNotEmpty()) return c.deviceId == deviceId
        if (deviceId.isNotEmpty()) save(c.copy(deviceId = deviceId))
        true
    }

    fun save(c: Conn) = synchronized(lock) {
        val old = load()
        val edit = p.edit()
        if (old != null && old.scope != c.scope) edit.putString("pc_" + old.identity(), old.scope)
        if (c.deviceId.isNotEmpty()) edit.remove("pc_" + c.identity(""))
        edit.putString("pc_" + c.identity(), c.scope)
            .putString("scope", c.scope).putString("deviceId", c.deviceId).putString("scheme", c.scheme).putString("host", c.host).putInt("port", c.port)
            .putString("pathQuery", c.pathQuery).putString("token", c.token).apply()
    }

    /** 거절한 클립보드 값의 지문(SHA-256) — 같은 값으로 다시 묻지 않는다. 토큰이 든 값이라 원문은 저장하지 않는다. */
    var clipDeclined: String?
        get() = p.getString("clipDeclined", null)
        set(v) { p.edit().putString("clipDeclined", v).apply() }

    /** 프록시가 마지막으로 바인딩한 포트(origin 고정용). */
    var proxyPort: Int
        get() = p.getInt("proxyPort", 17332)
        set(v) { p.edit().putInt("proxyPort", v).apply() }
}

sealed class PingResult {
    class Ok(val deviceId: String) : PingResult()
    object AuthFail : PingResult()
    data class Other(val code: Int) : PingResult()
    data class Unreachable(val why: String) : PingResult()
}

object Ping {
    /** 블로킹 — 백그라운드 스레드에서 호출. Bearer 헤더로 `/api/v1/ping`(토큰은 URL 에 싣지 않음). */
    fun run(c: Conn): PingResult {
        return try {
            val conn = URL(c.origin + "/api/v1/ping").openConnection() as HttpURLConnection
            conn.connectTimeout = 3000
            conn.readTimeout = 3000
            conn.setRequestProperty("Authorization", "Bearer ${c.token}")
            conn.useCaches = false
            try {
                when (val code = conn.responseCode) {
                    200 -> {
                        val json = conn.inputStream.bufferedReader().use { JSONObject(it.readText()) }
                        PingResult.Ok(json.optString("device_id").trim())
                    }
                    401, 403 -> PingResult.AuthFail
                    else -> PingResult.Other(code)
                }
            } finally { conn.disconnect() }
        } catch (e: Exception) {
            PingResult.Unreachable(e.javaClass.simpleName + ": " + (e.message ?: "").take(80))
        }
    }
}

/** 로그에 URL 이 들어갈 때는 항상 이걸 거친다. */
fun redact(s: String): String = Regex("(token=)[^&#\\s\"']+").replace(s, "\$1REDACTED")
