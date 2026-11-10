/**
 * 시각 QA 캡처 — 떠 있는 개발 빌드에 CDP 로 붙어 알림·모달 장면을 열고 PNG 로 남긴다.
 *
 * 앱은 이 스크립트가 띄우지 않는다. 디버깅 포트를 열어 직접 띄운다(smoke.mjs 와 같은 9222):
 *   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 npm run tauri:dev
 *
 * 쓰기: npm run qa:visual -- [장면...] [--themes dark,light] [--out <폴더>] [--port 9222]
 *   장면을 안 주면 전부. 목록은 아래 SCENES 의 키. 산출물 기본 위치는 OS 임시 폴더(노트 원문이
 *   찍히므로 저장소 안에 두지 않는다).
 *
 * 데이터는 바꾸지 않는다 — 토스트는 이벤트 채널로 직접 쏘고(되돌리기 콜백은 빈 함수), 오류
 * 토스트는 없는 id 로 note_get 을 부르는 읽기 실패다. 모달은 열기만 하고 X(취소 경로)로 닫는다.
 * 테마는 applyCssVars 로 화면에만 입히고 끝나면 applyRoot 로 저장값을 되돌린다(설정 저장 없음).
 * 장면 본문은 vite 가 서빙하는 /src 모듈을 페이지 안에서 import 해 앱과 같은 인스턴스를 쓴다.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listPages, CdpSession } from "./bench/cdp.mjs";

const NO_NOTE = "00000000-0000-0000-0000-000000000000";

// 각 장면: 페이지 안에서 도는 async 함수 본문(문자열). 문자열을 돌려주면 "건너뜀" 사유로 찍는다.
const SCENES = {
  "base": ``,
  "toast-feedback": `
    const inv = await mod('/src/lib/invoke.ts');
    inv.emitNotice('의미 검색 모델을 불러오지 못해 키워드 검색으로 대신합니다.');
    try { await inv.call('__visual_qa_missing__'); } catch {}
    try { await inv.call('note_get', { id: '${NO_NOTE}' }); } catch {}`,
  "toast-actions": `
    const u = await mod('/src/lib/undo.ts');
    const p = await mod('/src/lib/progressToast.ts');
    u.showToastOnly('노트 "회의록"을 휴지통으로 옮겼습니다', () => {}, { ttlMs: 8000 });
    u.showToastOnly('PDF로 내보냈습니다 — 회의록.pdf', () => {}, { ttlMs: 8000, actionLabel: '기본 앱으로 열기', extraAction: { label: '폴더 열기', onAction: () => {} } });
    p.emitProgress('visual-qa', '노트 정리 중… 12 / 48');`,
  "toast-duplicate": `
    const inv = await mod('/src/lib/invoke.ts');
    for (let i = 0; i < 2; i++) { try { await inv.call('note_get', { id: '${NO_NOTE}' }); } catch {} }`,
  "popover-notifications": `document.querySelector('button[aria-label="오늘의 알림"]')?.click();`,
  "popover-history": `[...document.querySelectorAll('button[aria-label]')].find((b) => b.getAttribute('aria-label').startsWith('활동 기록'))?.click();`,
  "modal-trash": `(await mod('/src/stores/ui.ts')).useUiStore.getState().openTrash();`,
  "modal-filter": `(await mod('/src/stores/ui.ts')).useUiStore.getState().openFilters();`,
  "modal-export": `
    const n = (await mod('/src/stores/notes.ts')).useNotesStore.getState().activeNote?.note;
    if (!n) return '열린 노트 없음';
    (await mod('/src/stores/exportModal.ts')).openExportModal({ noteId: n.id, noteTitle: n.title || '', sectionId: null });`,
  // 휴지통이 비어 있으면 확인 대화상자를 열 행이 없다.
  "modal-confirm-nested": `
    (await mod('/src/stores/ui.ts')).useUiStore.getState().openTrash();
    await sleep(900);
    const del = [...document.querySelectorAll('[data-testid=modal-shell] button')].find((b) => b.textContent.trim() === '완전히 삭제');
    if (!del) return '휴지통이 비어 있음';
    del.click();`,
};

// 장면 사이 정리 — 모달은 X 로(취소 경로), 토스트는 닫기 버튼으로, 진행 토스트는 채널로 끈다.
const RESET = `
  // 맨 위(마지막) 모달부터 — 첫 번째를 누르면 바깥 모달만 닫히고 그 안의 확인이 상태로 남는다.
  for (let i = 0; i < 4; i++) {
    const x = [...document.querySelectorAll('[data-testid=modal-close-btn]')].pop();
    if (!x) break;
    x.click(); await sleep(250);
  }
  (await mod('/src/lib/progressToast.ts')).emitProgress('visual-qa', null);
  // 토스트 영역의 aria-label 붙은 버튼 = 닫기(행동 버튼엔 aria-label 이 없다). 라벨 문구는 로케일마다 달라 보지 않는다.
  document.querySelectorAll('[role=region][data-keep-live] button[aria-label]').forEach((b) => b.click());
  await sleep(200);`;

const THEME = (theme) => `
  const { useSettingsStore } = await mod('/src/stores/settings.ts');
  const { applyCssVars } = await mod('/src/lib/appearance.ts');
  ${theme ? `applyCssVars({ ...useSettingsStore.getState(), theme: '${theme}' });` : `useSettingsStore.getState().applyRoot();`}`;

function parseArgs(argv) {
  const opts = { scenes: [], themes: ["dark", "light"], out: null, port: 9222 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--themes") opts.themes = argv[++i].split(",");
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--port") opts.port = Number(argv[++i]);
    else opts.scenes.push(a);
  }
  const unknown = opts.scenes.filter((s) => !(s in SCENES));
  if (unknown.length) throw new Error(`모르는 장면: ${unknown.join(", ")} — 가능: ${Object.keys(SCENES).join(", ")}`);
  if (!opts.scenes.length) opts.scenes = Object.keys(SCENES);
  opts.out ??= join(tmpdir(), "brise-visual-qa", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const page = (await listPages(opts.port)).find((p) => /localhost:5183\/?$/.test(p.url));
  if (!page) {
    console.error(`포트 ${opts.port} 에 본 창이 없다. 앱을 디버깅 포트로 띄웠는지 확인:\n  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=${opts.port} npm run tauri:dev`);
    process.exit(1);
  }
  const s = await CdpSession.open(page.webSocketDebuggerUrl, { label: "main" });
  const run = async (body) => {
    const r = await s.send("Runtime.evaluate", {
      // mod: HMR 로 고친 모듈은 앱이 `?t=…` URL 로 들고 있다 — 맨 경로로 import 하면 다른 인스턴스라 이벤트가
      // 앱에 닿지 않는다. 앱이 실제로 불러온 URL(리소스 타이밍의 마지막 것)로 import 한다.
      expression: `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const mod = (p) => import([...performance.getEntriesByType('resource')].map((e) => e.name).filter((u) => new URL(u).pathname === p).pop() ?? p); ${body} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result?.value;
  };
  // 팝오버는 실제 키 입력이라야 닫힌다(합성 KeyboardEvent 는 일부 리스너가 무시).
  const escape = async () => {
    for (const type of ["keyDown", "keyUp"]) await s.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  };

  mkdirSync(opts.out, { recursive: true });
  try {
    for (const theme of opts.themes) {
      await run(THEME(theme));
      for (const name of opts.scenes) {
        await run(RESET);
        await escape();
        await new Promise((r) => setTimeout(r, 300));
        const skipped = await run(SCENES[name]);
        if (typeof skipped === "string") {
          console.log(`- ${theme}/${name}: 건너뜀 (${skipped})`);
          continue;
        }
        await new Promise((r) => setTimeout(r, 900)); // 지연 로드 모달 + 등장 애니메이션
        const { data } = await s.send("Page.captureScreenshot", { format: "png" });
        const file = join(opts.out, `${theme}-${name}.png`);
        writeFileSync(file, Buffer.from(data, "base64"));
        console.log(`✓ ${file}`);
      }
    }
  } finally {
    await run(RESET).catch(() => {}); // silent-ok: 정리 실패해도 캡처 결과는 이미 디스크에 있다
    await escape().catch(() => {}); // silent-ok: 위와 같음
    await run(THEME(null)).catch((e) => console.error("테마 복원 실패 — 앱에서 Ctrl+R:", e.message));
    s.close();
  }
  console.log(`\n${opts.out}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
