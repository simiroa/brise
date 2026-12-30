import { useEffect, useState, type CSSProperties, type KeyboardEvent } from "react";
import { call, callSilent } from "../../lib/invoke";
import { aiLeavesPc } from "../../lib/dataMap";
import { useFeatureBriefTrigger } from "../../lib/useFeatureBrief";
import type { AiProfileUsage as AiProfileUsageStats } from "../../lib/commands.gen";
import { t } from "../../i18n/t";
import {
  clampUtf8,
  isLocalProfile,
  PROFILE_NAME_MAX_BYTES,
  MAIN_AI_PROFILE,
  newProfileId,
  profileUsage,
  profileUsageCount,
  type AiProfile,
  type AiProfileUsage,
} from "../../lib/aiProfiles";
import { mutateAiProfiles } from "../../lib/aiProfileWrite";
import { ContextMenuShell } from "../common/ContextMenuShell";
import { PromptDialog } from "../PromptDialog";
import { IconMoreHorizontal, IconPlus } from "../icons";
import { Badge } from "./Badge";
import { SubGroup } from "./SubGroup";
import { anchorId } from "./settingsAnchor";
import type { useAiProfiles } from "./useAiProfiles";

const rowStyle = (selected: boolean): CSSProperties => ({
  display: "flex",
  alignItems: "center",
  gap: "var(--space-3)",
  padding: "var(--space-2) var(--space-3)",
  cursor: "pointer",
  borderBottom: "1px solid var(--divider)",
  background: selected ? "var(--hover)" : "transparent",
  boxShadow: selected ? "inset 3px 0 0 var(--accent)" : undefined,
});

// 키를 리터럴로 둔다 — 동적 키는 check-i18n 의 미사용 검사와 키 삭제 보호를 우회한다.
const SERVICE_LABEL: Record<string, () => string> = {
  chat: () => t("settings.ai_use_chat"),
  pet: () => t("settings.ai_use_pet"),
  collect: () => t("settings.ai_use_collect"),
  link: () => t("settings.ai_use_link"),
};

/** 줄 끝 "오늘 n회" / "오늘 n/한도회" — 프로필마다 하루치만 읽는다(IPC 하나). */
function TodayCount({ id, version }: { id: string; version: unknown }) {
  const [u, setU] = useState<AiProfileUsageStats | null>(null);
  useEffect(() => {
    let alive = true;
    callSilent<AiProfileUsageStats>("ai_profile_usage", { profile_id: id, days: 1 })
      .then((r) => alive && setU(r ?? null))
      .catch(() => {
        // silent-ok: callSilent 이 진단에 남겼다 — 못 읽으면 숫자를 숨긴다.
      });
    return () => {
      alive = false;
    };
  }, [id, version]);
  if (!u) return null;
  return (
    <span data-testid={`ai-profile-today-${id}`} style={{ fontSize: "var(--text-xs)", color: u.cap > 0 && u.today.calls >= u.cap ? "var(--danger)" : "var(--muted)", whiteSpace: "nowrap" }}>
      {u.cap > 0 ? t("settings.ai_usage_today_row_cap", { n: u.today.calls, cap: u.cap }) : t("settings.ai_usage_today_row", { n: u.today.calls })}
    </span>
  );
}

/** "쓰는 곳" 칩 — 챗·펫·수집·링크 제안(서비스) + 프리셋 n + 역할 n. 기본 프로필은 암묵적으로 따르는 곳까지 센다. 없으면 한 줄 문구. */
function UsageChips({ id, version }: { id: string; version: unknown }) {
  const [usage, setUsage] = useState<AiProfileUsage | null>(null);
  useEffect(() => {
    let alive = true;
    profileUsage(id)
      .then((u) => alive && setUsage(u))
      .catch(() => {
        // silent-ok: callSilent 이 진단에 남겼다 — 칩을 못 그리면 비워 둔다.
      });
    return () => {
      alive = false;
    };
  }, [id, version]);
  if (!usage) return null;
  const chips = [
    ...usage.services.flatMap((s) => (SERVICE_LABEL[s] ? [SERVICE_LABEL[s]()] : [])),
    ...(usage.presets > 0 ? [t("settings.ai_use_presets", { n: usage.presets })] : []),
    ...(usage.roles > 0 ? [t("settings.ai_use_roles", { n: usage.roles })] : []),
  ];
  if (chips.length === 0) {
    return (
      <span style={{ fontSize: "var(--text-xs)", color: "var(--faint)" }} data-testid={`ai-profile-usage-${id}`}>
        {t("settings.ai_use_none")}
      </span>
    );
  }
  return (
    <span style={{ display: "inline-flex", gap: "var(--space-1)", flexWrap: "wrap" }} data-testid={`ai-profile-usage-${id}`}>
      {chips.map((c) => (
        <span key={c} className="badge">
          {c}
        </span>
      ))}
    </span>
  );
}

/**
 * 설정 › AI 제공자 › AI 프로필 관리 카드(PLAN-2026-11-20 W1).
 * 줄 = 프로필 하나(메인 포함 — 특별한 건 [기본] 배지뿐). 줄을 고르면 아래 연결 폼이 그 프로필에 묶인다(고른 id 는 부모가 쥔다).
 * 추가 프로필은 `ai_profiles` 에 저장하고 키를 포함하므로 내보내기·동기화·원격 설정에서 빠진다. 쓰기는 aiProfileWrite 한 관문.
 */
export function AiProfileList({
  ai,
  selectedId,
  onSelect,
}: {
  ai: ReturnType<typeof useAiProfiles>;
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  const { profiles, defaultId, loaded, reload } = ai;
  const notifyFeatureBrief = useFeatureBriefTrigger();
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AiProfile | null>(null);

  const setDefault = async (id: string) => {
    const was = profiles.find((p) => p.id === defaultId);
    const now = profiles.find((p) => p.id === id);
    try {
      await call("settings_set", { entries: { ai_default_profile: id } });
      await reload();
      // 기본을 PC 안 프로필에서 PC 밖으로 나가는 프로필로 옮기면 새 화살표다 — 프로바이더 전환과 같은 작동 안내 관문.
      if (was && now) notifyFeatureBrief("ai", ai.aiEnabled && aiLeavesPc(was.provider, was.endpoint), ai.aiEnabled && aiLeavesPc(now.provider, now.endpoint));
    } catch {
      // call() 이 토스트를 띄웠다 — 화면은 아직 안 바꿨으니 되돌릴 것이 없다.
    }
  };

  /** 새 항목을 만들어 저장하고 고른다. 저장이 실패하면 아무것도 안 바뀐다(토스트는 call()). */
  const append = async (item: Record<string, unknown>) => {
    try {
      await mutateAiProfiles((raw) => [...raw, item]);
      await reload();
      onSelect(item.id as string);
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다(mutateAiProfiles 의 읽기·쓰기 모두 call) — 화면은 아직 안 바꿨다.
    }
  };

  const startAdd = () =>
    void append({ id: newProfileId(profiles.map((p) => p.id)), name: t("settings.ai_profile_new_name"), provider: "openai", endpoint: "", api_key: "", model: "" });

  const clone = (p: AiProfile) => {
    const id = newProfileId(profiles.map((x) => x.id));
    const name = clampUtf8(t("settings.ai_profile_copy_name", { name: p.name }), PROFILE_NAME_MAX_BYTES);
    // 추가 프로필은 항목 통째로 복사한다(이 화면이 모르는 필드까지). 메인은 ai_* 값에서 새 항목을 만든다.
    void (async () => {
      try {
        await mutateAiProfiles((raw) => {
          const src = raw.find((x) => x.id === p.id);
          const base = src ?? { provider: p.provider, endpoint: p.endpoint, api_key: p.api_key, model: p.model };
          return [...raw, { ...base, id, name }];
        });
        await reload();
        onSelect(id);
      } catch {
        // silent-ok: call() 이 토스트를 띄웠다 — 복제 전이라 되돌릴 것이 없다.
      }
    })();
  };

  const confirmDelete = async () => {
    const target = pendingDelete;
    if (!target) return;
    try {
      await mutateAiProfiles((raw) => raw.filter((p) => p.id !== target.id));
      await reload();
      if (selectedId === target.id) onSelect(defaultId);
      setPendingDelete(null);
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다 — 확인창은 열어 둔다.
    }
  };

  // 삭제 확인에 보일 사용처 수 — 확인창이 열릴 때 한 번 센다(실패하면 0 = 일반 문구; 진단은 callSilent 가 이미 남겼다).
  const [usage, setUsage] = useState(0);
  useEffect(() => {
    setUsage(0);
    if (!pendingDelete) return;
    let alive = true;
    profileUsageCount(pendingDelete.id)
      .then((n) => alive && setUsage(n))
      .catch(() => {
        // silent-ok: 사용처 수를 모르면 일반 확인 문구로 간다.
      });
    return () => {
      alive = false;
    };
  }, [pendingDelete]);

  const menuTarget = menu ? profiles.find((p) => p.id === menu.id) : undefined;

  return (
    <div id={anchorId("ai_profiles")}>
      <SubGroup title={t("settings.ai_profiles_title")} hint={t("settings.ai_profiles_hint")} data-testid="settings-ai-profiles">
        <div style={{ border: "1px solid var(--divider)", borderRadius: "var(--radius-md)", overflow: "hidden" }}>
          {loaded &&
            profiles.map((p) => {
              const isDefault = p.id === defaultId;
              const configured = p.provider === "ollama" || !!p.api_key;
              const pick = () => onSelect(p.id);
              const onKey = (e: KeyboardEvent) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  pick();
                }
              };
              return (
                <div
                  key={p.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={p.id === selectedId}
                  data-testid={`ai-profile-row-${p.id}`}
                  style={rowStyle(p.id === selectedId)}
                  onClick={pick}
                  onKeyDown={onKey}
                >
                  <span
                    title={configured ? t("settings.ai_profile_dot_ok") : t("settings.ai_profile_dot_none")}
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      flex: "none",
                      background: configured ? "var(--ok)" : "var(--faint)",
                    }}
                  />
                  <span style={{ fontWeight: 600, color: "var(--text)" }}>{p.name}</span>
                  {isDefault && <Badge tone="accent">{t("settings.ai_profile_default_badge")}</Badge>}
                  <span style={{ fontSize: "var(--text-sm)", color: "var(--muted)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {[p.provider, p.model].filter(Boolean).join(" · ")}
                  </span>
                  <Badge tone="neutral">
                    {isLocalProfile(p) ? t("settings.ai_profile_local") : t("settings.ai_profile_leaves")}
                  </Badge>
                  <span style={{ flex: 1 }}>
                    <UsageChips id={p.id} version={profiles} />
                  </span>
                  <TodayCount id={p.id} version={profiles} />
                  <button
                    type="button"
                    className="btn"
                    aria-label={t("settings.ai_profile_more")}
                    data-testid={`ai-profile-more-${p.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const r = e.currentTarget.getBoundingClientRect();
                      setMenu({ id: p.id, x: r.right, y: r.bottom });
                    }}
                  >
                    <IconMoreHorizontal size={16} />
                  </button>
                </div>
              );
            })}
          <button
            type="button"
            className="btn"
            style={{ margin: "var(--space-2) var(--space-3)", display: "inline-flex", alignItems: "center", gap: "var(--space-1)" }}
            onClick={startAdd}
            data-testid="ai-profile-add"
          >
            <IconPlus size={14} />
            {t("settings.ai_profile_add")}
          </button>
        </div>
      </SubGroup>

      {menu && menuTarget && (
        <ContextMenuShell anchor={menu} onClose={() => setMenu(null)} minWidth={150} testId="ai-profile-menu" ariaLabel={t("settings.ai_profile_more")}>
          {menuTarget.id !== defaultId && (
            <button
              type="button"
              className="menu-row menu-item"
              onClick={() => {
                setMenu(null);
                void setDefault(menuTarget.id);
              }}
            >
              {t("settings.ai_profile_set_default")}
            </button>
          )}
          <button
            type="button"
            className="menu-row menu-item"
            onClick={() => {
              setMenu(null);
              clone(menuTarget);
            }}
          >
            {t("settings.ai_profile_clone")}
          </button>
          {menuTarget.id !== MAIN_AI_PROFILE && (
            <button
              type="button"
              className="menu-row menu-item"
              disabled={menuTarget.id === defaultId}
              title={menuTarget.id === defaultId ? t("settings.ai_profile_delete_default_blocked") : undefined}
              onClick={() => {
                setMenu(null);
                setPendingDelete(menuTarget);
              }}
            >
              {t("common.delete")}
            </button>
          )}
        </ContextMenuShell>
      )}

      {pendingDelete && (
        <PromptDialog
          title={t("settings.ai_profile_delete_title", { name: pendingDelete.name })}
          description={
            usage > 0 ? t("settings.ai_profile_delete_confirm_used", { n: usage }) : t("settings.ai_profile_delete_confirm")
          }
          mode="confirm"
          danger
          confirmLabel={t("common.delete")}
          onCancel={() => setPendingDelete(null)}
          onSubmit={() => void confirmDelete()}
        />
      )}
    </div>
  );
}
