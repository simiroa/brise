package com.brise.shell

import android.app.AlertDialog
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.security.MessageDigest
import java.security.SecureRandom
import kotlin.concurrent.thread

private const val ACTION_OPEN_SETTINGS = "com.brise.shell.OPEN_SETTINGS"
/** 바로가기·빠른 설정 타일 → 새 메모(`kind` = note | voice). 페이지가 `?quick=` 또는 `brise-quick` 이벤트로 받는다(src/mobile/useQuickAction.ts). */
internal const val ACTION_QUICK = "com.brise.shell.QUICK"
internal const val EXTRA_QUICK_KIND = "kind"

/**
 * 단일 Activity. FrameLayout 에 WebView · 연결 실패 오버레이 · 연결 설정 화면을 겹쳐 둔다.
 * WebView 는 항상 PC 가 아니라 앱 안 프록시(http://localhost:<port>)를 연다 — [ProxyServer] 참조.
 *
 * 이 클래스는 조립 · 생명주기 · 연결(프록시+쿠키+URL) 흐름만 맡는다. 나머지는 관심사별 파일:
 * 권한 [PermissionGate] · 위치 [ShellLocation] · JS 브리지 [ShellBridge] ·
 * WebView 정책 [ShellWebViewClient]/[ShellChromeClient] · 실패 화면 [ErrorOverlay] · 연결 설정 [SetupView].
 */
class MainActivity : ComponentActivity() {
    private lateinit var store: ConnStore
    private lateinit var web: WebView
    private lateinit var errorView: ErrorOverlay
    private lateinit var setup: SetupView
    private lateinit var bridge: ShellBridge
    private val ui = Handler(Looper.getMainLooper())

    private var conn: Conn? = null
    private var proxy: ProxyServer? = null
    private var proxyBase: String? = null
    /** 프로세스(액티비티)마다 새로 만든다. 프록시 접근 제한용 쿠키 값. */
    private val shellSecret: String = ByteArray(24).also { SecureRandom().nextBytes(it) }
        .joinToString("") { "%02x".format(it) }
    private var loadFailed = false
    private var lastBackAt = 0L
    /** 연결이 없는 첫 실행에서 창이 처음 포커스를 받을 때 클립보드를 한 번 본다(Android 10+ 는 포커스가 있어야 읽힌다). */
    private var clipboardPending = false
    private val debuggable by lazy { (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0 }

    private val proxyPort get() = proxy?.port ?: 0
    private fun isOwnOrigin(u: Uri) = u.scheme == "http" && u.host == "localhost" && u.port == proxyPort

    // registerForActivityResult 를 쓰는 협력자는 액티비티가 STARTED 가 되기 전(= 여기, 프로퍼티 초기화)에 한 번만 만든다.
    private val perms = PermissionGate(this)
    private val chrome = ShellChromeClient(this, perms, ::isOwnOrigin)
    private val location = ShellLocation(this, perms)
    // 다른 앱에서 "가져오기"로 온 내용을 받아 두는 곳 — 페이지가 브리지로 당겨 간다([ShellBridge]).
    private val imports by lazy { ShellImport.shared(this) }
    // 보낼 것 대기열·올리기 주체·읽기용 사본·화면 캐시(W2) — PC별 저장소를 사용하며 앱이 닫혀도 [SyncWorker] 가 같은 엔진을 부른다.
    private val engine by lazy { SyncEngine.shared(this) }
    private val appCache by lazy { AppCache.shared(this) }
    // PC 가 더 새 APK 를 들고 있으면 "새 앱이 있어요" 안내(ShellUpdate) — 앞으로 올 때마다 조용히 확인한다.
    private val update by lazy { ShellUpdate(this) }

    // ---- 화면 구성 ----
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ShellDiag.init(this)
        ShellDiag.info("shell", "start", "v" + (try { packageManager.getPackageInfo(packageName, 0).versionName } catch (_: Exception) { "?" }) + " sdk" + android.os.Build.VERSION.SDK_INT)
        store = ConnStore(this)
        if (debuggable) WebView.setWebContentsDebuggingEnabled(true)

        val root = FrameLayout(this)
        setContentView(root)
        // targetSdk 35 는 edge-to-edge 강제 — 시스템 바·키보드 높이만큼 안쪽으로 민다.
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val i = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(i.left, i.top, i.right, i.bottom)
            WindowInsetsCompat.CONSUMED
        }

        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(-1, -1))
        web.applyShellSettings()
        web.webViewClient = ShellWebViewClient(
            act = this,
            isOwnOrigin = ::isOwnOrigin,
            loadFailed = { loadFailed },
            onOwnPageLoaded = { errorView.visibility = View.GONE },
            onConnectionFailure = ::showConnectionError,
            imports = imports,
        )
        web.webChromeClient = chrome
        bridge = ShellBridge(this, web, location, imports, engine, engine.store, engine.cache) { proxyPort }
        engine.onChanged = { ui.post(::notifyQueueChanged) }
        SyncWorker.schedule(this)

        errorView = ErrorOverlay(
            this,
            onRetry = { conn?.let { openConnection(it) } ?: showSetup() },
            onOpenSettings = ::showSetup,
        )
        root.addView(errorView, FrameLayout.LayoutParams(-1, -1))

        setup = SetupView(this, onSave = { c -> verifyAndSave(c, manual = true) }, onCancel = { closeSetup() })
        setup.visibility = View.GONE
        root.addView(setup, FrameLayout.LayoutParams(-1, -1))

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = onBack()
        })

        // 가져오기로 시작됐다면 내용을 받아 둔다. 프로세스가 죽었다 복원된 경우(savedInstanceState != null)에는 시스템이 원래
        // 인텐트를 다시 주는데, 그걸 또 받으면 이미 처리한 가져오기가 되살아난다.
        if (savedInstanceState == null) acceptImport(intent)
        conn = store.load()
        if (savedInstanceState == null) acceptQuick(intent)
        val openSettings = intent?.action == ACTION_OPEN_SETTINGS
        // 딥링크 연결 제안(확인 창은 저장 전 필수). 재생성(savedInstanceState != null)에서는 원래 인텐트를 다시 받지 않는다.
        val deepLinked = savedInstanceState == null && acceptDeepLink(intent)
        clipboardPending = conn == null && !deepLinked && savedInstanceState == null
        if (openSettings || conn == null) showSetup() else openConnection(conn!!)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && clipboardPending) { clipboardPending = false; offerClipboardConnection() }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.action == ACTION_OPEN_SETTINGS) showSetup() else if (acceptQuick(intent)) Unit else if (!acceptDeepLink(intent)) acceptImport(intent)
    }

    // ---- 빠른 등록(바로가기·타일) ----
    /** 페이지가 뜨기 전에 온 빠른 등록 — 다음 [openConnection] 이 주소에 실어 보낸다(한 번). */
    private var pendingQuick: String? = null

    /** QUICK 인텐트면 받아 두고 true. 페이지가 떠 있으면 이벤트로, 아니면 다음 로드의 주소로. 같은 인텐트가 재생성으로 다시 처리되지 않게 평범한 실행 인텐트로 바꾼다. */
    private fun acceptQuick(intent: Intent?): Boolean {
        if (intent?.action != ACTION_QUICK) return false
        val kind = intent.getStringExtra(EXTRA_QUICK_KIND)?.takeIf { it == "note" || it == "voice" } ?: "note"
        setIntent(Intent(Intent.ACTION_MAIN))
        val url = web.url
        if (conn != null && !loadFailed && url != null && isOwnOrigin(Uri.parse(url))) {
            web.evaluateJavascript("window.dispatchEvent(new CustomEvent('brise-quick',{detail:'$kind'}))", null)
        } else {
            pendingQuick = kind
        }
        return true
    }

    // ---- brise://connect 딥링크 · 클립보드 보조 ----
    /** brise://connect 인텐트면 연결을 제안하고 true. 같은 인텐트가 재생성으로 다시 처리되지 않게 평범한 실행 인텐트로 바꾼다. */
    private fun acceptDeepLink(intent: Intent?): Boolean {
        val data = intent?.takeIf { it.action == Intent.ACTION_VIEW }?.dataString ?: return false
        val parsed = ConnParser.parseDeepLink(data) ?: return false
        setIntent(Intent(Intent.ACTION_MAIN))
        when (parsed) {
            is ParseResult.Ok -> proposeConnection(parsed.conn, fromClipboard = null)
            is ParseResult.Fail -> showLinkError(getString(parsed.reasonRes))
        }
        return true
    }

    /** 연결이 없는 첫 실행: 클립보드에 우리 주소가 있으면 같은 확인 창으로 제안한다. 값은 로그에 남기지 않는다. */
    private fun offerClipboardConnection() {
        val text = try {
            (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString()
        } catch (_: Exception) { null }
        val c = ConnParser.parseClipboard(text) ?: return
        val fp = sha256(text!!.trim())
        if (store.clipDeclined == fp) return // 이미 거절한 값 — 다시 묻지 않는다
        proposeConnection(c, fromClipboard = fp)
    }

    private fun sha256(s: String) = MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }

    /**
     * 저장 전 확인 창 → Ping 검증 → 저장·열기. 확인 전에는 store.save 도 openConnection 도 하지 않는다.
     * 같은 origin·같은 토큰의 기존 연결이면 창 없이 그대로 둔다. 비예상 호스트는 더 강한 경고(차단 아님).
     */
    private fun proposeConnection(c: Conn, fromClipboard: String?) {
        val old = store.load()
        if (old != null && old.origin == c.origin && old.token == c.token && !engine.deviceChanged()) {
            setup.hide()
            return
        }
        val msg = StringBuilder(getString(R.string.link_confirm_body, "${c.host}:${c.port}"))
        if (!ConnParser.isExpectedHost(c.host)) msg.append("\n\n").append(getString(R.string.link_unexpected_warn))
        AlertDialog.Builder(this)
            .setTitle(R.string.link_confirm_title)
            .setMessage(msg.toString())
            .setPositiveButton(R.string.link_connect) { _, _ -> verifyAndSave(c) }
            .setNegativeButton(R.string.setup_cancel) { _, _ -> if (fromClipboard != null) store.clipDeclined = fromClipboard }
            .setOnCancelListener { if (fromClipboard != null) store.clipDeclined = fromClipboard }
            .show()
    }

    private var verifySeq = 0
    private fun verifyAndSave(c: Conn, manual: Boolean = false) {
        val seq = ++verifySeq
        Toast.makeText(this, R.string.test_running, Toast.LENGTH_SHORT).show()
        thread(name = "link-verify") {
            val r = Ping.run(c)
            Log.i(LOG_TAG, "deep link verify ${c.origin} -> $r")
            ui.post {
                if (isFinishing || isDestroyed || seq != verifySeq) return@post
                when (r) {
                    is PingResult.Ok -> confirmDestination(store.resolve(c, r.deviceId))
                    is PingResult.AuthFail -> showLinkError(getString(R.string.test_auth))
                    is PingResult.Other -> showLinkError(getString(R.string.test_other, r.code))
                    is PingResult.Unreachable -> {
                        // 처음 설정하거나 같은 연결을 다시 저장할 때는 오프라인 사용을 허용한다.
                        val old = store.load()
                        if (manual && (old == null || (old.origin == c.origin && old.token == c.token))) {
                            confirmDestination(c.copy(scope = old?.scope.orEmpty(), deviceId = old?.deviceId.orEmpty()))
                        } else showLinkError(getString(R.string.test_unreachable))
                    }
                }
            }
        }
    }

    private fun confirmDestination(c: Conn) {
        if (engine.scope == c.scope) {
            store.save(c)
            setup.hide()
            openConnection(c)
            engine.requestFlush()
            return
        }
        val seq = verifySeq
        thread(name = "queue-switch") {
            val ids = engine.store.movableIds()
            ui.post {
                if (isFinishing || isDestroyed || seq != verifySeq) return@post
                val dialog = AlertDialog.Builder(this)
                    .setTitle(getString(R.string.link_confirm_body, c.origin))
                    .setMessage(R.string.link_replace_warn)
                    .setPositiveButton(R.string.link_keep) { _, _ -> switchPc(c, emptyList()) }
                    .setNegativeButton(R.string.setup_cancel, null)
                if (ids.isNotEmpty()) dialog.setNeutralButton(getString(R.string.link_move, ids.size)) { _, _ ->
                    switchPc(c, ids)
                }
                dialog.show()
            }
        }
    }

    private fun switchPc(c: Conn, ids: List<String>) {
        ++verifySeq
        thread(name = "queue-transfer") {
            val moved = if (ids.isEmpty()) 0 else engine.store.movePending(ids, SyncEngine.shared(this, c.scope).store)
            ui.post {
                if (isFinishing || isDestroyed) return@post
                if (moved != ids.size) Toast.makeText(this, R.string.link_move_partial, Toast.LENGTH_LONG).show()
                store.save(c)
                // 기존 WebView의 미완료 요청은 이전 저장소에만 접근한다.
                setIntent(Intent(Intent.ACTION_MAIN))
                recreate()
            }
        }
    }

    private fun showLinkError(msg: String) {
        AlertDialog.Builder(this).setTitle(R.string.link_failed_title).setMessage(msg).setPositiveButton(android.R.string.ok, null).show()
    }

    /** 가져오기 인텐트면 받아 두고, 받는 대로 떠 있는 페이지에 알린다(아직 로드 전이면 페이지가 부팅 때 당겨 간다). */
    private fun acceptImport(intent: Intent?) {
        if (intent == null) return
        if (imports.accept(intent) { ui.post(::notifyImportReady) }) {
            // 같은 인텐트가 설정 변경·재생성으로 다시 처리되지 않게 평범한 실행 인텐트로 바꿔 둔다.
            setIntent(Intent(Intent.ACTION_MAIN))
        }
    }

    /** 페이지에 "새 가져오기가 있다"는 신호만 보낸다(데이터 없음 — 내용은 페이지가 브리지로 당겨 간다). 우리 origin 일 때만. */
    private fun notifyImportReady() {
        val url = web.url ?: return
        if (!isOwnOrigin(Uri.parse(url))) return
        web.evaluateJavascript("window.dispatchEvent(new Event('brise-import-ready'))", null)
    }

    /** 페이지에 "대기열·연결 상태가 바뀌었다"는 신호만 보낸다(데이터 없음 — 화면이 `queueStatus` 로 당겨 간다). */
    private fun notifyQueueChanged() {
        val url = web.url ?: return
        if (!isOwnOrigin(Uri.parse(url))) return
        web.evaluateJavascript("window.dispatchEvent(new Event('brise-queue-changed'))", null)
    }

    override fun onResume() {
        super.onResume()
        engine.requestFlush() // 앞으로 돌아올 때마다 한 번 — PC 가 보이면 쌓인 것을 올린다
        update.onResume() // 설치 허용 설정에 다녀온 경우 이어서 설치
        val c = conn ?: return
        if (setup.visibility == View.VISIBLE) return
        if (!loadFailed) update.checkIfDue(c)
        // 연결 실패 상태였다면 앱이 앞으로 돌아올 때 자동 재시도. 프록시 소켓이 죽었어도 다시 연다.
        if (loadFailed || proxy?.alive == false) {
            Log.i(LOG_TAG, "onResume: retry (failed=$loadFailed alive=${proxy?.alive})")
            openConnection(c)
        }
    }

    override fun onDestroy() {
        engine.onChanged = null // 죽은 액티비티를 붙들지 않는다
        proxy?.stop()
        web.destroy()
        super.onDestroy()
    }

    private fun showSetup() {
        errorView.visibility = View.GONE
        setup.show(store.load(), canCancel = store.load() != null)
    }

    private fun closeSetup() {
        ++verifySeq
        setup.hide()
        // 취소: 이전 화면(웹 또는 실패 오버레이)로 복귀.
        if (loadFailed) errorView.visibility = View.VISIBLE
    }

    private fun onBack() {
        when {
            setup.visibility == View.VISIBLE -> if (store.load() != null) closeSetup() else finish()
            errorView.visibility == View.VISIBLE -> finish()
            web.canGoBack() -> web.goBack() // MobileApp.goBack() = history.back() 과 같은 스택
            else -> {
                val now = System.currentTimeMillis()
                if (now - lastBackAt < 1500) finish()
                else { lastBackAt = now; Toast.makeText(this, R.string.back_again, Toast.LENGTH_SHORT).show() }
            }
        }
    }

    // ---- 연결 ----
    private fun ensureProxy(c: Conn): ProxyServer {
        val p = proxy
        if (p != null && p.alive && proxyBase == c.origin) return p
        p?.stop()
        val np = ProxyServer(c.origin, store.proxyPort, shellSecret, { store.proxyPort = it }, appCache)
        proxy = np; proxyBase = c.origin
        bridge.install(np.port)
        return np
    }

    /** 프록시를 준비하고, 시크릿 쿠키를 심은 뒤, 토큰 포함 URL 을 연다. 매 실행·재시도마다 호출. */
    private fun openConnection(c: Conn) {
        conn = c
        loadFailed = false
        errorView.markRetrying()
        val p = try { ensureProxy(c) } catch (e: Exception) {
            ShellDiag.error("proxy", "start_failed", e.javaClass.simpleName + ": " + (e.message ?: "")); showConnectionError(); return
        }
        val url = c.localUrl(p.port) + (pendingQuick?.let { "&quick=$it" } ?: "")
        pendingQuick = null
        Log.i(LOG_TAG, "loading ${redact(url)} (target ${c.origin})")
        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        // HttpOnly: 페이지 JS 가 읽지 못하게. 쿠키는 포트와 무관하게 호스트(localhost)에 붙는다 — 그래서 WebView 가
        // 우리 origin 밖의 localhost 포트로 가지 못하게 shouldInterceptRequest 에서 막는다.
        cm.setCookie("http://localhost:${p.port}/", "$SHELL_COOKIE=$shellSecret; Path=/; HttpOnly") {
            cm.flush()
            ui.post { web.loadUrl(url) }
        }
    }

    private fun showConnectionError() {
        loadFailed = true
        errorView.showFailure(visible = setup.visibility != View.VISIBLE, conn = conn)
    }
}
