import type { KeyboardEvent, ReactNode } from "react";
import { t } from "../../i18n/t";
import { openSettings, type SettingsTarget } from "../../lib/openSettings";
import { aiLeavesPc, collectPaused, outwardArrows, truthy, type DataArrow } from "../../lib/dataMap";
import type { ConceptId } from "../../lib/featureBriefs";
import "./guide.css";

/**
 * 개념 도해 (DESIGN.md §안내, PLAN-2026-11-20-guide-structure). 개념 6개를 그린다 — 기능은 `highlight`
 * 로 자기 칸만 강조해서 같은 그림을 쓴다. 코드 이름에 `diagram` 을 쓰지 않는다(관계도 기능과 충돌).
 *
 * 살아있는 도해(data_map·connect·collect)는 `snap`(설정 원시값)을 **읽기만** 한다. 칸을 누르면
 * openSettings 로 그 설정 행에 간다 — 도해 안에서 값을 바꾸지 않는다.
 */
export interface GuideSnapshot {
  settings: Record<string, unknown>;
  collectSources: number;
}

interface FigureProps {
  figure: ConceptId;
  highlight?: string;
  snap: GuideSnapshot | null;
}

export function ConceptFigure({ figure, highlight, snap }: FigureProps) {
  const body =
    figure === "data_map" ? <DataMap hl={highlight} snap={snap} /> :
    figure === "auto_change" ? <AutoChange hl={highlight} /> :
    figure === "notebook" ? <NotebookTree hl={highlight} /> :
    figure === "connect" ? <Connect hl={highlight} snap={snap} /> :
    figure === "collect" ? <CollectFlow hl={highlight} snap={snap} /> :
    <AutomationFlow hl={highlight} />;
  return (
    <div className="concept-figure" data-testid={`concept-figure-${figure}`} data-highlight={highlight ?? ""}>
      {body}
    </div>
  );
}

/* ── 공용 조각 ─────────────────────────────────────────────── */

type NodeState = "on" | "off" | "neutral";

function go(target: SettingsTarget | undefined) {
  if (target) void openSettings(target);
}

function Node(props: {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  sub?: string;
  hl?: string;
  state?: NodeState;
  target?: SettingsTarget;
  variant?: "box" | "cell" | "frame";
}) {
  const { id, x, y, w, h, label, sub, hl, state = "neutral", target, variant = "box" } = props;
  const active = hl === id;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      go(target);
    }
  };
  return (
    <g
      className={`cf-node cf-node--${variant}`}
      data-node={id}
      data-state={state}
      data-active={active ? "true" : undefined}
      role={target ? "button" : undefined}
      tabIndex={target ? 0 : undefined}
      aria-label={target ? `${label}${sub ? ` — ${sub}` : ""}` : undefined}
      onClick={target ? () => go(target) : undefined}
      onKeyDown={target ? onKey : undefined}
    >
      <rect x={x} y={y} width={w} height={h} rx={variant === "frame" ? 10 : 7} />
      <text className="cf-label" x={x + 12} y={y + (sub || variant === "frame" ? 21 : h / 2 + 4)}>
        {label}
      </text>
      {sub ? (
        <text className="cf-sub" x={x + 12} y={y + 38}>
          {sub}
        </text>
      ) : null}
    </g>
  );
}

function Arrow({ id, d, hl, state = "on", both = false }: { id: string; d: string; hl?: string; state?: NodeState; both?: boolean }) {
  return (
    <path
      className="cf-arrow"
      data-arrow={id}
      data-state={state}
      data-active={hl === id ? "true" : undefined}
      d={d}
      markerEnd={state === "off" ? undefined : "url(#cf-head)"}
      markerStart={both && state !== "off" ? "url(#cf-tail)" : undefined}
    />
  );
}

function Svg({ h, label, children }: { h: number; label: string; children: ReactNode }) {
  return (
    <svg viewBox={`0 0 640 ${h}`} width="100%" role="img" aria-label={label}>
      <defs>
        <marker id="cf-head" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0,0 L8,4 L0,8z" className="cf-head" />
        </marker>
        <marker id="cf-tail" viewBox="0 0 8 8" refX="1" refY="4" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M8,0 L0,4 L8,8z" className="cf-head" />
        </marker>
      </defs>
      {children}
    </svg>
  );
}

function Caption({ children }: { children: ReactNode }) {
  return <p className="concept-figure__state">{children}</p>;
}

const onOff = (on: boolean): NodeState => (on ? "on" : "off");

/* ── C1 데이터 지도 (살아있음) ────────────────────────────── */

const ARROW_LABEL: Record<DataArrow, string> = {
  ai: "guide.map_ai",
  web: "guide.map_web",
  location: "guide.map_location",
  collect: "guide.map_collect",
  devices: "guide.map_devices",
};

function DataMap({ hl, snap }: { hl?: string; snap: GuideSnapshot | null }) {
  const s = snap?.settings ?? {};
  const out = snap ? outwardArrows(snap) : null;
  const st = (a: DataArrow): NodeState => (out ? onOff(out.has(a)) : "neutral");
  const aiOn = truthy(s.ai_enabled);
  const localAi = aiOn && !aiLeavesPc(s.ai_provider, s.ai_endpoint);
  const provider = typeof s.ai_provider === "string" && s.ai_provider ? s.ai_provider : "";
  const backup = typeof s.backup_auto_interval === "string" ? s.backup_auto_interval : "";
  const backupSub =
    backup === "daily" ? t("guide.map_backup_daily") : backup === "weekly" ? t("guide.map_backup_weekly") : backup === "off" ? t("guide.map_backup_off") : "";
  return (
    <>
      <Svg h={300} label={t("guide.concept_data_map")}>
        <Node id="pc" variant="frame" x={200} y={30} w={240} h={240} label={t("guide.map_pc")} />
        <Node id="notes" variant="cell" x={214} y={70} w={102} h={50} label={t("guide.map_notes")} sub={t("guide.map_notes_sub")} hl={hl} target={{ page: "data" }} />
        <Node id="attachments" variant="cell" x={324} y={70} w={102} h={50} label={t("guide.map_attachments")} hl={hl} target="attachment_storage_mode" />
        <Node id="backup" variant="cell" x={214} y={130} w={102} h={50} label={t("guide.map_backup")} sub={backupSub} hl={hl} state={backup ? onOff(backup !== "off") : "neutral"} target="backup_auto" />
        <Node id="local_ai" variant="cell" x={324} y={130} w={102} h={50} label={t("guide.map_local_ai")} sub={localAi ? t("guide.map_in_use") : t("guide.map_not_used")} hl={hl} state={snap ? onOff(localAi) : "neutral"} target="ai_master" />
        <Node id="export" variant="cell" x={214} y={190} w={212} h={50} label={t("guide.map_export")} sub={t("guide.map_export_sub")} hl={hl} target="export_notebook" />

        <Node id="ai" x={12} y={30} w={150} h={50} label={t("guide.map_ai")} sub={provider && out?.has("ai") ? provider : t("guide.map_ai_sub")} hl={hl} state={st("ai")} target="ai_master" />
        <Node id="web" x={12} y={125} w={150} h={50} label={t("guide.map_web")} sub={t("guide.map_web_sub")} hl={hl} state={st("web")} target={{ page: "ai_chat" }} />
        <Node id="location" x={12} y={220} w={150} h={50} label={t("guide.map_location")} sub={t("guide.map_location_sub")} hl={hl} state={st("location")} target="region_enabled" />
        <Node id="devices" x={478} y={30} w={150} h={50} label={t("guide.map_devices")} sub={t("guide.map_devices_sub")} hl={hl} state={st("devices")} target="sync_enable" />
        <Node id="collect" x={478} y={125} w={150} h={50} label={t("guide.map_collect")} sub={snap ? t("guide.map_sources", { n: snap.collectSources }) : ""} hl={hl} state={st("collect")} target="sources" />

        <Arrow id="ai" d="M200,55 L166,55" hl={hl} state={st("ai")} />
        <Arrow id="web" d="M200,150 L166,150" hl={hl} state={st("web")} />
        <Arrow id="location" d="M200,245 L166,245" hl={hl} state={st("location")} />
        <Arrow id="devices" d="M444,55 L474,55" hl={hl} state={st("devices")} both />
        <Arrow id="collect" d="M444,150 L474,150" hl={hl} state={st("collect")} />
      </Svg>
      {out ? (
        <Caption>
          {out.size === 0
            ? t("guide.map_state_none")
            : t("guide.map_state_out", { list: [...out].map((a) => t(ARROW_LABEL[a])).join(" · ") })}
        </Caption>
      ) : null}
    </>
  );
}

/* ── C2 자동으로 바뀌는 것 (정적, 2축 표) ─────────────────── */

// 항목 id → [라벨, 보조] (리터럴 키 — check-i18n 미사용 검사가 리터럴만 인정한다)
const AUTO_ITEMS: Record<string, [string, string]> = {
  refine: ["guide.auto_refine", "guide.auto_refine_sub"],
  chat_section: ["guide.auto_chat_section", "guide.auto_chat_section_sub"],
  date_auto: ["guide.auto_date_auto", "guide.auto_date_auto_sub"],
  organize: ["guide.auto_organize", "guide.auto_organize_sub"],
  nudge: ["guide.auto_nudge", "guide.auto_nudge_sub"],
  collect: ["guide.auto_collect", "guide.auto_collect_sub"],
  link: ["guide.auto_link", "guide.auto_link_sub"],
};

function AutoChange({ hl }: { hl?: string }) {
  const colX = [132, 386];
  const rowY = [48, 128, 208];
  const rows = ["guide.auto_row_section", "guide.auto_row_meta", "guide.auto_row_outside"];
  // [row][col] = 칸 안의 항목 id 들
  const cells: string[][][] = [
    [["refine"], ["chat_section"]],
    [["date_auto"], ["organize", "nudge"]],
    [["collect"], ["link"]],
  ];
  return (
    <>
      <Svg h={290} label={t("guide.concept_auto_change")}>
        <text className="cf-axis" x={colX[0] + 8} y={30}>{t("guide.auto_col_direct")}</text>
        <text className="cf-axis" x={colX[1] + 8} y={30}>{t("guide.auto_col_suggest")}</text>
        {rows.map((r, ri) => (
          <text key={r} className="cf-axis" x={8} y={rowY[ri] + 38}>{t(r)}</text>
        ))}
        {cells.map((row, ri) =>
          row.map((items, ci) => (
            <g key={`${ri}-${ci}`}>
              <rect className="cf-grid" x={colX[ci]} y={rowY[ri]} width={246} height={72} rx={7} />
              {items.map((id, ii) => (
                <Node
                  key={id}
                  id={id}
                  variant="cell"
                  x={colX[ci] + 8 + ii * 119}
                  y={rowY[ri] + 8}
                  w={items.length > 1 ? 111 : 230}
                  h={56}
                  label={t(AUTO_ITEMS[id][0])}
                  sub={t(AUTO_ITEMS[id][1])}
                  hl={hl}
                />
              ))}
            </g>
          )),
        )}
      </Svg>
      <Caption>{t("guide.auto_state")}</Caption>
    </>
  );
}

/* ── C3 노트북 · 노트 · 섹션 (정적, 포함 관계) ───────────── */

function NotebookTree({ hl }: { hl?: string }) {
  return (
    <Svg h={230} label={t("guide.concept_notebook")}>
      <Node id="notebook" variant="frame" x={12} y={12} w={420} h={206} label={t("guide.nb_notebook")} sub={t("guide.nb_notebook_sub")} hl={hl} />
      <Node id="folder" variant="frame" x={28} y={66} w={388} h={140} label={t("guide.nb_folder")} hl={hl} />
      <Node id="note" variant="frame" x={44} y={100} w={356} h={96} label={t("guide.nb_note")} hl={hl} />
      <Node id="section" variant="cell" x={60} y={132} w={104} h={50} label={t("guide.nb_section")} hl={hl} />
      <Node id="section2" variant="cell" x={172} y={132} w={104} h={50} label={t("guide.nb_section")} hl={hl} />
      <Node id="section3" variant="cell" x={284} y={132} w={104} h={50} label={t("guide.nb_section")} hl={hl} />
      <Node id="preview" x={460} y={100} w={168} h={96} label={t("guide.nb_preview")} sub={t("guide.nb_preview_sub")} hl={hl} />
      <Arrow id="preview" d="M400,148 L456,148" hl={hl} />
    </Svg>
  );
}

/* ── C4 다른 기기·앱 연결 (살아있음) ─────────────────────── */

function Connect({ hl, snap }: { hl?: string; snap: GuideSnapshot | null }) {
  const s = snap?.settings ?? {};
  const sync = snap ? onOff(truthy(s.sync_enabled)) : "neutral";
  const capture = snap
    ? onOff(truthy(s.capture_clip_enabled) || truthy(s.capture_visits_enabled) || truthy(s.capture_ledger_enabled))
    : "neutral";
  const peers: { id: string; y: number; state: NodeState; label: string; sub: string }[] = [
    { id: "phone", y: 20, state: sync, label: "guide.conn_phone", sub: "guide.conn_phone_sub" },
    { id: "automation_app", y: 82, state: capture, label: "guide.conn_automation_app", sub: "guide.conn_automation_app_sub" },
    { id: "extension", y: 144, state: sync, label: "guide.conn_extension", sub: "guide.conn_extension_sub" },
    { id: "agent", y: 206, state: sync, label: "guide.conn_agent", sub: "guide.conn_agent_sub" },
  ];
  return (
    <>
      <Svg h={270} label={t("guide.concept_connect")}>
        <Node id="pc" variant="frame" x={12} y={70} w={180} h={120} label={t("guide.map_pc")} sub={t("guide.conn_server")} hl={hl} state={sync} target="sync_enable" />
        <Node id="token" variant="cell" x={234} y={106} w={130} h={50} label={t("guide.conn_token")} sub={t("guide.conn_token_sub")} hl={hl} target="sync_enable" />
        {peers.map((p) => (
          <g key={p.id}>
            <Node id={p.id} x={430} y={p.y} w={198} h={46} label={t(p.label)} sub={t(p.sub)} hl={hl} state={p.state} target="sync_enable" />
            <Arrow id={p.id} d={`M368,131 L426,${p.y + 23}`} hl={hl} state={p.state} both />
          </g>
        ))}
        <Arrow id="token" d="M192,131 L230,131" hl={hl} state={sync} both />
      </Svg>
      {snap ? <Caption>{sync === "on" ? t("guide.conn_state_on") : t("guide.conn_state_off")}</Caption> : null}
    </>
  );
}

/* ── C5 수집 흐름 (살아있음) ─────────────────────────────── */

function CollectFlow({ hl, snap }: { hl?: string; snap: GuideSnapshot | null }) {
  const s = snap?.settings ?? {};
  const n = snap?.collectSources ?? 0;
  const running = snap ? n > 0 && !collectPaused(s.collect_paused_until) : false;
  const steps: { id: string; label: string; sub: string; state: NodeState; target: SettingsTarget }[] = [
    { id: "sources", label: t("guide.col_sources"), sub: snap ? t("guide.map_sources", { n }) : "", state: snap ? onOff(n > 0) : "neutral", target: "sources" },
    { id: "schedule", label: t("guide.col_schedule"), sub: snap ? (running ? t("guide.col_running") : t("guide.col_paused")) : "", state: snap ? onOff(running) : "neutral", target: "collect_enabled" },
    { id: "test", label: t("guide.col_test"), sub: t("guide.col_test_sub"), state: "neutral", target: "sources" },
    { id: "into_note", label: t("guide.col_into_note"), sub: t("guide.col_into_note_sub"), state: "neutral", target: "collect_history" },
  ];
  return (
    <>
      <Svg h={130} label={t("guide.concept_collect")}>
        {steps.map((st, i) => (
          <g key={st.id}>
            <Node id={st.id} x={12 + i * 158} y={34} w={140} h={56} label={st.label} sub={st.sub} hl={hl} state={st.state} target={st.target} />
            {i < steps.length - 1 ? <Arrow id={`${st.id}_next`} d={`M${154 + i * 158},62 L${168 + i * 158},62`} hl={hl} /> : null}
          </g>
        ))}
      </Svg>
      {snap ? <Caption>{running ? t("guide.col_state_on") : t("guide.col_state_off")}</Caption> : null}
    </>
  );
}

/* ── C6 자동화 역할 (정적) ───────────────────────────────── */

function AutomationFlow({ hl }: { hl?: string }) {
  return (
    <Svg h={170} label={t("guide.concept_automation")}>
      <Node id="inbox" x={12} y={50} w={150} h={56} label={t("guide.auto6_inbox")} sub={t("guide.auto6_inbox_sub")} hl={hl} />
      <Node id="roles" variant="frame" x={210} y={18} w={210} h={120} label={t("guide.auto6_roles")} sub={t("guide.auto6_roles_sub")} hl={hl} />
      <Node id="role1" variant="cell" x={224} y={72} w={88} h={50} label={t("guide.auto6_role", { n: 1 })} hl={hl} />
      <Node id="role2" variant="cell" x={320} y={72} w={88} h={50} label={t("guide.auto6_role", { n: 2 })} hl={hl} />
      <Node id="result" x={468} y={18} w={160} h={56} label={t("guide.auto6_result")} sub={t("guide.auto6_result_sub")} hl={hl} />
      <Node id="notify" x={468} y={90} w={160} h={48} label={t("guide.auto6_notify")} hl={hl} />
      <Arrow id="inbox" d="M162,78 L206,78" hl={hl} />
      <Arrow id="result" d="M420,58 L464,46" hl={hl} />
      <Arrow id="notify" d="M420,98 L464,112" hl={hl} />
    </Svg>
  );
}
