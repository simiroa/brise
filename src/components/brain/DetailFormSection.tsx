/**
 * ✎ 모달 "양식" 탭(시안 J) — 액션을 양식(`automation_group_export` 글)으로 내보내고 가져온다.
 * 아이콘 줄(가져오기 · 내보내기 · 프리셋 ▾ · ＋ 프리셋으로 추가) 아래에 지금 값을 그대로 보이는 글 칸. 고치거나 파일·프리셋을 불러오면 [새 액션으로 가져오기].
 * 이 노트북에 없는 폴더는 가져오기 전에 어떤 폴더로 이을지 고른다(고르지 않으면 빈칸 — 백엔드가 [검사]로 막는다).
 * 내 프리셋 = 설정 `brain_form_presets`(앱 전역, [{id,name,json}]) — 추가만 한다(지우기·이름 바꾸기 없음). 기본 제공은 `formModel.BUILTIN_FORM_PRESETS`(데이터).
 */
import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n/t";
import { call, callSilent, emitNotice } from "../../lib/invoke";
import type { AutomationGroup, AutomationGroupExportOutput, AutomationGroupImportOutput, Folder } from "../../lib/commands.gen";
import { folderDisplayName } from "../../lib/folderScope";
import { refusalMessage, runRefusal } from "./checkModel";
import { BUILTIN_FORM_PRESETS, applyFolderMap, missingFolders, parseForm, type FormPreset } from "./formModel";
import "./formTab.css";

const PRESETS_KEY = "brain_form_presets";

/** 웹뷰 텍스트 내려받기 — `lib/ical` 의 같은 함수는 달력 전체를 끌고 와서(부팅 번들) 여기 따로 둔다. */
function downloadJson(filename: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  // z-ok: 다운로드용 임시 앵커(안 보인다)
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 100);
}

export function DetailFormSection({ group, folders, workspaceId, onImported, onBusy }: { group: AutomationGroup; folders: Folder[]; workspaceId: string; onImported: () => void; onBusy: (b: boolean) => void }) {
  const [current, setCurrent] = useState<string | null>(null); // 이 액션의 지금 양식 글
  const [edited, setEdited] = useState<string | null>(null); // 고친·불러온 글(없으면 지금 값을 보인다)
  const [mine, setMine] = useState<FormPreset[]>([]);
  const [open, setOpen] = useState(false);
  const [map, setMap] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const working = (b: boolean) => {
    if (!alive.current) return;
    setBusy(b);
    onBusy(b);
  };

  // 지금 값 — 액션이 다시 읽힐 때마다(저장·가져오기) 새로 받는다. 고치던 글은 건드리지 않는다.
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const r = await call<AutomationGroupExportOutput>("automation_group_export", { group_id: group.id });
        if (live) setCurrent(r.json);
      } catch (e) {
        if (live && runRefusal(e)) emitNotice(refusalMessage(e)); // call() 이 진단·토스트를 남겼다
      }
    })();
    return () => {
      live = false;
    };
  }, [group]);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const r = await callSilent<{ settings: Record<string, unknown> }>("settings_get_all", {});
        const v = r?.settings?.[PRESETS_KEY];
        if (live && Array.isArray(v)) setMine(v.filter((p): p is FormPreset => !!p && typeof p.id === "string" && typeof p.json === "string").map((p) => ({ ...p, desc: "" })));
      } catch {
        // silent-ok: callSilent 가 진단을 남겼다 — 내 프리셋은 빈 채로.
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const shown = edited ?? current ?? "";
  const dirty = edited !== null && edited !== current;
  const parsed = dirty ? parseForm(edited) : null;
  const missing = parsed?.ok ? missingFolders(parsed.form, folders.map((f) => f.name)) : [];

  const load = (raw: string) => {
    setEdited(raw);
    setMap({});
    setOpen(false);
  };

  const readFile = async (f: File) => {
    try {
      load(await f.text());
    } catch {
      // silent-ok: 파일을 못 읽은 건 입력이 비어 있는 것과 같다 — 칸은 그대로.
    } finally {
      if (file.current) file.current.value = "";
    }
  };

  const doExport = () => {
    if (current === null) return;
    const safe = group.name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "action";
    downloadJson(`${safe}.brise-action.json`, current);
    emitNotice(t("roles.io_exported"));
  };

  const addPreset = async () => {
    if (current === null) return;
    const prev = mine;
    const entry: FormPreset = { id: `form-${Date.now().toString(36)}`, name: group.name, desc: "", json: current };
    const next = [entry, ...prev];
    setMine(next); // 낙관적 — 거절되면 되돌린다
    try {
      await call("settings_set", { entries: { [PRESETS_KEY]: next.map((p) => ({ id: p.id, name: p.name, json: p.json })) } });
      emitNotice(t("roles.frm_preset_added", { name: group.name }));
    } catch {
      if (alive.current) setMine(prev); // call() 이 토스트·진단 로그를 남겼다 — 화면만 되돌린다
    }
  };

  const apply = async () => {
    if (!parsed?.ok || busy) return;
    working(true);
    try {
      const json = missing.length ? applyFolderMap(parsed.form, map) : edited!;
      const r = await call<AutomationGroupImportOutput>("automation_group_import", { workspace_id: workspaceId, json, replace_group_id: group.id }); // 덮어쓰기(오너 2026-11-13) — 새 액션이 아니라 이 카드
      emitNotice(t("roles.io_imported", { name: r.group.name }));
      if (alive.current) {
        setEdited(null);
        setMap({});
      }
      onImported();
    } catch (e) {
      if (runRefusal(e)) emitNotice(refusalMessage(e)); // `not_json:`·`unknown_version:` — call() 이 진단을 남겼다
    }
    working(false);
  };

  const lists: [string, FormPreset[]][] = [
    [t("roles.frm_mine"), mine],
    [t("roles.frm_builtin"), BUILTIN_FORM_PRESETS],
  ];

  return (
    <section className="dm__sec frm" data-testid="detail-sec-form">
      <div className="frm__tool">
        <input ref={file} type="file" accept=".json,.txt,application/json" hidden data-testid="frm-file" onChange={(e) => e.target.files?.[0] && void readFile(e.target.files[0])} />
        <button type="button" className="btn btn--sm" data-testid="frm-import" title={t("roles.frm_import")} aria-label={t("roles.frm_import")} disabled={busy} onClick={() => file.current?.click()}>
          ⇩
        </button>
        <button type="button" className="btn btn--sm" data-testid="frm-export" title={t("roles.frm_export")} aria-label={t("roles.frm_export")} disabled={busy || current === null} onClick={doExport}>
          ⇧
        </button>
        <span className="frm__pre">
          <button type="button" className="btn btn--sm" data-testid="frm-preset" aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={() => setOpen((o) => !o)}>
            {t("roles.frm_preset")} ▾
          </button>
          {open && (
            <div className="frm__drop" role="menu" data-testid="frm-preset-list">
              {lists.map(([title, list]) =>
                list.length === 0 ? null : (
                  <div key={title}>
                    <div className="frm__grp dm__faint">{title}</div>
                    {list.map((p) => (
                      <button key={p.id} type="button" role="menuitem" className="frm__opt" data-testid={`frm-pick-${p.id}`} onClick={() => load(p.json)}>
                        <span>{p.name}</span>
                        {p.desc && <span className="dm__faint">{p.desc}</span>}
                      </button>
                    ))}
                  </div>
                ),
              )}
              <div className="dm__faint frm__hint">{t("roles.frm_preset_hint")}</div>
            </div>
          )}
        </span>
        <button type="button" className="btn btn--sm" data-testid="frm-add-preset" title={t("roles.frm_preset_add")} aria-label={t("roles.frm_preset_add")} disabled={busy || current === null} onClick={() => void addPreset()}>
          ＋
        </button>
      </div>
      <textarea className="field frm__raw" data-testid="frm-raw" aria-label={t("roles.frm_raw")} spellCheck={false} value={shown} onChange={(e) => setEdited(e.target.value)} />
      <div className="frm__stat" data-testid="frm-stat">
        {!dirty ? (
          <span className="dm__faint">{t("roles.frm_stat_now")}</span>
        ) : !parsed?.ok ? (
          <span className="frm__bad" data-testid="frm-err">
            {parsed?.err === "version" ? t("roles.frm_err_version") : parsed?.err === "object" ? t("roles.frm_err_object") : t("roles.frm_err_json")}
          </span>
        ) : (
          <>
            {missing.length > 0 && (
              <>
                <span className="dm__faint">{t("roles.frm_missing", { n: missing.length })}</span>
                {missing.map((n) => (
                  <label key={n} className="frm__map">
                    <span>{n}</span>
                    <select className="field-select" data-testid={`frm-map-${n}`} value={map[n] ?? ""} onChange={(e) => setMap((m) => ({ ...m, [n]: e.target.value }))}>
                      <option value="">{t("roles.frm_blank")}</option>
                      {folders.map((f) => (
                        <option key={f.id} value={f.name}>
                          {folderDisplayName(f)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </>
            )}
            <div className="dm__row">
              <span className="dm__faint">{t("roles.frm_apply_hint")}</span>
              <span className="dm__sp" />
              <button type="button" className="btn btn--sm" data-testid="frm-reset" onClick={() => setEdited(null)}>
                {t("roles.frm_reset")}
              </button>
              <button type="button" className="btn btn-primary btn--sm" data-testid="frm-apply" disabled={busy} onClick={() => void apply()}>
                {t("roles.frm_apply")}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
