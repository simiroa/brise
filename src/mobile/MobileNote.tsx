import "../styles/mobileNote.css";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Attachment, NoteDetail, StatusEntry } from "../lib/commands.gen";
import { insertImageAtPos } from "../components/editor/insertImageAtPos";
import { useNotesStore } from "../stores/notes";
import { pickInitialSection } from "../lib/lastSection";
import { useSettingsStore } from "../stores/settings";
import { usePresetsStore, TODO_PRESET_BODY_MD } from "../stores/presets";
import { callSilent } from "../lib/invoke";
import { t } from "../i18n/t";
import { IconArrowLeft } from "../components/icons";
import { shouldShowCapturePresets } from "./mobileEditorSupport";
import { MobileAiSheet } from "./MobileAiSheet";
import { MobileNoteBadges } from "./MobileNoteBadges";
import { MobileAttachSheet, type AttachSheetHandle } from "./MobileAttachSheet";
import { MobileNoteActionBar } from "./MobileNoteActionBar";
import { MobileDockSlot } from "./MobileDockSlot";
import { MobileNoteFab } from "./MobileNoteFab";
import { MobileNudgeBubble } from "./MobileNudgeBubble";
import { MobileSectionStrip } from "./MobileSectionStrip";
import { MobileVoiceRecorder } from "./MobileVoiceRecorder";
import { MobileInputChips } from "./MobileInputChips";
import { MobileSaveBanner, MobileRemoteChangeBanner, MobileStashRecoveryBanner } from "./MobileNoteBanners";
import { MobileNoteBody } from "./MobileNoteBody";
import { useMobileBodyEditor } from "./useMobileBodyEditor";
import { useFabScrollMargin } from "./useFabScrollMargin";
import { useMobileNoteSave } from "./useMobileNoteSave";
import { useMobileUnsavedStash } from "./useMobileUnsavedStash";
import { useMobileSectionOps } from "./useMobileSectionOps";
import { useWikiNoteRole } from "../components/editor/useWikiNoteRole";
import { useMobileCapturePreset } from "./useMobileCapturePreset";
import { useMobileInputChips } from "./useMobileInputChips";
import { useMobileVoiceTranscript } from "./useMobileVoiceTranscript";
import { useMobileAttachUpload } from "./useMobileAttachUpload";
import { useMobileNudgeChips } from "./useMobileNudgeChips";
import { getVoicePosition } from "./mobileNoteInputActions";
import { storedTitleOrEmpty } from "../lib/noteTitle";
import { starterBody } from "./writeDraft";
import { MobileNoteInfoSheet } from "./MobileNoteInfoSheet";
import { syncAgoOf } from "./syncAgo";
import { useMobileQueueDraft, type QueueSaveState } from "./useMobileQueueDraft";
import { useMobileAiAvailability } from "./useMobileAiAvailability";
import type { QueueItemV1 } from "./syncQueue";
import type { ImportPlan } from "./mobileImport";

interface MobileNoteProps {
  /** 머리의 ← (MobileApp: 입력이면 leaveCapture, 노트면 saveAndLeaveNote — 둘 다 flush 뒤 나간다). 저장하기 버튼은 없다
   *  (오너 2026-10-10): 타이핑이 700ms 디바운스로 저장하고, 제목 줄 오른쪽 끝(MobileSaveStatus)이 저장 상태를 보여 준다.
   *  키보드도 저절로 올리지 않는다(D2) — 본문을 탭하면 그때 포커스한다(MobileNoteBody). */
  onBack: () => void;
  /** 입력(capture) 진입만 true. The ONLY difference left between the two entry points: the capture
   *  preset stack (and the first-save location chip). Chrome is identical either way (owner 2026-07-30 item 1). */
  capture?: boolean;
  /** Wiki-link tap navigation (note:// anchors in the body). Same `(id) => void` shape as
   *  MobileHome/MobileSearch/MobileTree's onOpenNote — MobileApp wires all four to the same
   *  `openNote` (flushAll -> selectNote -> navigate("note")), so a tap mid-draft still flushes the
   *  pending edit before swapping activeNote out from under it. Required (not optional) so a wiring
   *  gap at a call site is a tsc error, not a silently inert tap. */
  onOpenNote: (id: string) => void;
  /** PC 가 안 닿아 **읽기용 사본**으로 연 노트(W5) — 마지막으로 받은 시각(ms). 있으면 고칠 수 없다(내용 잠금과 같은 막음) + 이유 띠를 말한다. */
  offlineSavedAt?: number;
  /** PC 연결이 끊긴 상태 여부 — true 이고 새 초안이면 셸 대기열 초안 모드로 동작한다. */
  offline?: boolean;
  /** 이어 쓸 셸 대기열 초안(resume) 또는 올라가기 전에 다시 연 항목. */
  queueDraft?: QueueItemV1 | null;
  /** 외부 앱 공유 가져오기 시드. */
  seed?: ImportPlan | null;
  /** 바로가기 "음성 메모" 진입 시 녹음 시트를 바로 연다. */
  autoOpen?: "voice";
  /** AI 미연결 시 설정 탭으로 바로 이동. */
  onOpenSettings?: () => void;
}

/** Imperative handle for the 입력 tab's exit path (MobileApp::leaveCapture) — a tab-bar tap away
 *  from capture doesn't go through this component's own back button, so MobileApp needs a way to
 *  (a) flush the pending debounced edit and AWAIT it (the unmount cleanup in useSectionEditor also
 *  flushes, but fire-and-forget — nothing can wait on it, and the post-save decision below must not
 *  run before the write has landed) and (b) read the just-typed plain-text length to decide whether
 *  the post-save AI interstitial should show, without duplicating mdSerializeHtml/stripHtmlForDisplay
 *  logic in MobileApp. */
export interface MobileNoteHandle {
  flushAndMeasure: () => Promise<number>;
  /** W1/K1: MobileApp 의 listenRemoteNoteWrite(onFocusSkipped) 가 부른다 — 이 노트에 원격 쓰기가
   *  왔는데 포커스 보호로 reloadActive() 를 건너뛴 경우다. noteId 가 지금 열려 있는 노트와 다르면
   *  (드문 레이스) 배너는 그냥 무시된다 — 렌더 쪽에서 note.id 로 다시 비교하므로 여기선 체크가
   *  필요 없다. */
  notifyRemoteChange: (noteId: string) => void;
  /** V5: 마지막 본문 저장이 실패해 이 기기에만 있는 글이 있는가. flushAndMeasure 직후에 읽는다
   *  (flush 가 한 번 재시도하므로). 나가기 경로가 이걸로 "저장된 줄 알고 나가는" 일을 막는다. */
  hasUnsavedFailure: () => boolean;
  /** V5: 나가기를 막았을 때 MobileApp 이 부른다. 화면에 실패 배너를 띄우고, 사용자가 [그래도 나가기]를
   *  고르면 본문을 이 기기에 보관(unsavedStash — 클립보드는 덤)한 뒤 proceed 를 실행한다. 보관도 복사도
   *  못 했으면 나가지 않는다. 보관한 글은 그 노트를 다시 열 때 복구 배너로 돌아온다. */
  showLeaveBlocked: (proceed: () => void) => void;
  /** 가져온 초안을 나가며 노트로 만들기가 실패했다 — MobileApp.leaveCapture 가 부른다. 본문을 다시 "서버에 못 보낸 글"로 만들어, 이후
   *  나가기(뒤로·탭·하드웨어 뒤로)가 flush 로 노트 만들기를 다시 시도하고 또 실패하면 위 관문이 막는다. */
  markDraftUnsent: () => void;
  /** 셸 대기열 초안 모드 활성 여부. */
  isQueueDraftActive?: () => boolean;
  /** 나갈 때 대기열에 seal/정리한다 — 아직 대기열이 아닌 초안은 승격해서(셸 브리지가 없으면 "not_queue"). "closed" 가 아니면 초안은 남아 있다. */
  leaveQueueDraft?: () => Promise<"not_queue" | "closed" | "blocked">;
}

/**
 * View+edit unified, like desktop (EditorPanel.tsx) — trimmed for a single-screen phone flow: a
 * horizontally scrollable section strip (MobileSectionStrip; rename/reorder/delete live behind a
 * long-press there) in place of desktop's full tab bar. This file only ASSEMBLES the screen — state
 * and effects live in per-concern hooks:
 *
 *   useMobileBodyEditor      Tiptap instance, activeNote → screen sync, section switch
 *                            (useMobileSectionView: what is painted and how)
 *   useMobileNoteSave        flush/save failure (V5)/conflict (D2②)/remote change (K1)
 *   useMobileUnsavedStash    text kept on this device by "그래도 나가기" → recovery banner (new section)
 *   useMobileSectionOps      section rename/reorder/delete/insert, AI source replace
 *   useMobileCapturePreset   입력 screen's starter presets
 *   useMobileAttachUpload    attachment upload line
 *   useMobileVoiceTranscript voice → transcript → body insert
 *   useMobileInputChips      suggestion chips (date/location/photo-audio meta)
 *   useMobileNudgeChips      typing-detection suggestions: link/#tag → chip row, date/region → bubble above the sentence
 *   useFabScrollMargin       keeps the caret clear of the floating ＋ speed dial (MobileNoteFab): scrollThreshold + scrollMargin
 *
 * Screen layout (owner 2026-10-07, docs/mockups/2026-10-07-mobile-capture, "C 두 상태"): header · badges ·
 * section strip · S2 suggestion cards · body (with the FAB floating bottom-right) · nudge chip row · DOCK
 * (MobileNoteActionBar: [dynamic tool slot]; ✨ lives in the ＋ speed dial, the save state at the end of the title line). While the keyboard is open CSS hides the badges,
 * the strip and the S2 cards and slims the header (tabbar.css / note-header.css, `.mobile-app[data-kbd]`).
 *
 * No bodyCacheRef / skipNextContentLoadRef / bridgeAutoCreateDraft like desktop: those protect a draft's
 * live keystrokes from being clobbered when activeNote's reference changes mid-typing. This screen only
 * mounts once MobileApp has already called newNote()/selectNote() and navigated, and the few paths that
 * swap or re-create activeNote while it is mounted are covered differently: a wiki-link tap flushes
 * first (MobileApp::openNote), ensureMaterialized()'s draft -> real swap reads the already-just-saved
 * body_md back off the store (not stale data), and body-external patches (attachments/date/region —
 * the store deliberately leaves activeNote.sections' body stale for caret safety) are filtered by the
 * note-load effect's server-version check (useMobileBodyEditor, 결함 A 2026-10-07).
 *
 * Every hook call in this component sits ABOVE its `if (!activeNote || !editor) return null` early
 * return — CLAUDE.md 함정 1 (a hook past an early return blanked the whole app twice).
 * MobileNote.realEditor.test.tsx pins that with a real editor (null → note → null).
 */
export const MobileNote = forwardRef<MobileNoteHandle, MobileNoteProps>(function MobileNote(
  { onBack, capture = false, onOpenNote, offlineSavedAt, offline = false, queueDraft = null, seed = null, autoOpen, onOpenSettings },
  ref
) {
  const activeNote = useNotesStore((s) => s.activeNote);
  const activeBodyEmpty = useNotesStore((s) => s.activeBodyEmpty);
  const setTitle = useNotesStore((s) => s.setTitle);
  const setNoteYear = useNotesStore((s) => s.setNoteYear);
  const setEventPrecision = useNotesStore((s) => s.setEventPrecision);
  const setStatus = useNotesStore((s) => s.setStatus);
  const setRegion = useNotesStore((s) => s.setRegion);
  const setLocation = useNotesStore((s) => s.setLocation);
  // docs/PLAN-schedule-system.md §7.7/W5-6 — same store actions TitleBar.tsx's desktop bell already
  // uses (stores/notesActive.ts, landed in W5-4). Nothing new added to the store for mobile.
  const setRemind = useNotesStore((s) => s.setRemind);
  const setSchedule = useNotesStore((s) => s.setSchedule);
  const uiLang = useSettingsStore((s) => s.uiLang);
  const customPresets = usePresetsStore((s) => s.customPresets);
  const presetsLoaded = usePresetsStore((s) => s.loaded);
  const loadPresets = usePresetsStore((s) => s.load);

  const [aiSheetOpen, setAiSheetOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [customStatuses, setCustomStatuses] = useState<StatusEntry[]>([]);
  const [attachSheetOpen, setAttachSheetOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(autoOpen === "voice");
  const [badgesCollapseRev, setBadgesCollapseRev] = useState(0);
  const backingRef = useRef(false);
  // 스피드 다이얼의 "사진" 이 시트를 열지 않고 갤러리 입력만 누르는 손잡이 — 훅이라 조기 반환 위(함정 1).
  const attachSheetRef = useRef<AttachSheetHandle>(null);
  const uploadFallbackRef = useRef<(() => Promise<boolean>) | null>(null);

  const ed = useMobileBodyEditor({ activeNote });
  const { editor } = ed;
  const qDraft = useMobileQueueDraft({ ed, capture, offline, resume: queueDraft, seed });

  // 본문을 탭해 입력을 시작하면 펼쳐진 메타데이터 줄을 다시 1줄 컴팩트로 접는다.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const onFocus = () => setBadgesCollapseRev((r) => r + 1);
    editor.on("focus", onFocus);
    return () => {
      editor.off("focus", onFocus);
    };
  }, [editor]);

  // 화면 부트스트랩 — 오프라인/대기열 초안이면 불필요한 500 AI 프로브를 건너뛰고, 실패 시 3분 쿨다운을 둔다.
  const { ready: aiReady, probeNow: probeAiNow } = useMobileAiAvailability({
    probe: offlineSavedAt == null && !qDraft.active,
    offline,
  });

  // Same custom-preset store PresetList reads on desktop (kv-stored, see stores/presets.ts) —
  // nothing on the mobile path loads it yet, so this mirrors PresetList's own "load once" effect.
  useEffect(() => {
    if (!presetsLoaded && !offline && offlineSavedAt == null) void loadPresets();
  }, [presetsLoaded, loadPresets, offline, offlineSavedAt]);

  // Status badge vocabulary (owner feedback item 4) — `workspace_id: omit=active` resolves
  // server-side (workspace = 노트북), so this doesn't need the desktop taxonomy store's
  // workspace-scoped load() (stores/taxonomy.ts), which nothing on the mobile path bootstraps.
  // Best-effort: an empty list just means the status sheet only offers the 3 built-ins + "no status".
  const skipStatusList = offline || offlineSavedAt != null || qDraft.active;
  useEffect(() => {
    if (skipStatusList) return;
    let cancelled = false;
    callSilent<{ statuses: StatusEntry[] }>("workspace_status_list", {})
      .then((r) => {
        if (!cancelled) setCustomStatuses(r.statuses);
      })
      // silent-ok: 상태 어휘는 부가 정보 — 실패하면 기본 3개 + "상태 없음" 만 보인다(callSilent 가 진단은 남겼다).
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [skipStatusList]);

  const save = useMobileNoteSave(ed, {
    queueDraft: qDraft,
    onQueueFallback: async () => void (await uploadFallbackRef.current?.()),
  });
  const ops = useMobileSectionOps(ed, qDraft);
  // 세컨드 브레인 목차 노트면 잠금 띠 대신 "자동으로 만들어지는 목차" 띠(데스크톱 TitleBar 와 같은 커맨드, 장기 유지 L2 ⓓ).
  const wiki = useWikiNoteRole(activeNote?.note.id ?? null);
  const capturePreset = useMobileCapturePreset(ed, qDraft);
  const { inputChips, addChip } = useMobileInputChips({ capture, activeNote });
  const voice = useMobileVoiceTranscript({
    ed,
    bodyUnsavedRef: save.bodyUnsavedRef,
    insertSection: ops.insertSection,
    addChip,
  });
  const insertImageIntoBody = (attachment: Attachment) => {
    if (ed.readOnlyRef.current || ed.sectionRef.current?.kind !== "text") return;
    if (!editor || editor.isDestroyed || !attachment.rel_path) return;
    if (ed.sectionRef.current.id === "draft_sec") {
      const realSec = useNotesStore.getState().activeNote?.sections[0];
      if (realSec && realSec.id !== "draft_sec" && realSec.kind === "text") {
        ed.setActiveSection({ id: realSec.id, body: ed.sectionRef.current.body, kind: "text" });
      }
    }
    const pos = editor.state.selection?.to ?? editor.state.doc.content.size;
    insertImageAtPos(editor, attachment, pos);
    void ed.flushRef.current();
  };

  const upload = useMobileAttachUpload({
    onAudioUploaded: voice.onAudioUploaded,
    onImageUploaded: (att, noteId) => {
      if (useNotesStore.getState().activeNote?.note.id === noteId) insertImageIntoBody(att);
    },
    queueDraft: qDraft,
  });
  uploadFallbackRef.current = upload.flushFailedToQueue;

  const patchDraftMeta = (patch: Partial<NoteDetail["note"]>) => {
    const st = useNotesStore.getState();
    if (!st.activeNote) return;
    useNotesStore.setState({ activeNote: { ...st.activeNote, note: { ...st.activeNote.note, ...patch } } });
    qDraft.scheduleSave();
  };

  const { chips: nudgeChips, bubble: nudgeBubble } = useMobileNudgeChips({
    ed,
    activeNote,
    offlineDraft: qDraft.active,
    onLocalDate: (cand) => {
      patchDraftMeta({
        year: cand.payload.year,
        month: cand.payload.month ?? null,
        day: cand.payload.day ?? null,
      });
      return true;
    },
    onLocalRegion: (r) => {
      patchDraftMeta({ region: r.name, lat: r.lat, lng: r.lng });
      return true;
    },
  });
  // 문장 위 말풍선의 좌표 기준(.mobile-note-stage)과 보이는 범위(스크롤 영역) — 훅이라 조기 반환 위(함정 1).
  // 콜백 ref → 상태: 말풍선은 이 상자의 자식이라 ref 객체로는 첫 이펙트에서 null 이다(useNudgeBubblePlacement 주석).
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  // [그래도 나가기]가 이 기기에 보관한 글의 복구 — 훅이라 조기 반환 위(함정 1).
  const stash = useMobileUnsavedStash({ ed, noteId: activeNote?.note.id ?? null, bodyUnsavedRef: save.bodyUnsavedRef });
  useFabScrollMargin(editor, scrollEl);
  // M-15: 앱 전환·화면 끄기 → 서버에 못 보낸 글 조용히 보관, 돌아오면 거둔다(훅이라 조기 반환 위 — 함정 1).
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "hidden") void saveRef.current.stashOnHide().catch(() => {}); // silent-ok: 보관은 덤 — putStashes 가 진단을 남긴다
      else saveRef.current.dropHideStash();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  useImperativeHandle(ref, () => ({
    flushAndMeasure: async () => {
      await ed.flushRef.current();
      return editor?.getText().trim().length ?? 0;
    },
    notifyRemoteChange: save.notifyRemoteChange,
    // 업로드가 error 로 남은 채 나가는 것도 같은 관문으로 막는다(사진·파일은 이 화면과 함께 사라진다).
    hasUnsavedFailure: () =>
      save.bodyUnsavedRef.current || save.conflictOpen() || save.noteFailure() || upload.pendingRef.current.some((u) => u.status === "error"),
    showLeaveBlocked: save.showLeaveBlocked,
    markDraftUnsent: save.markDraftUnsent,
    isQueueDraftActive: () => qDraft.isActive(),
    leaveQueueDraft: async () => {
      if (!qDraft.isActive()) {
        if (!qDraft.canFallbackToQueue()) return "not_queue";
        qDraft.activateFromCurrentDraft();
      }
      // 서버로 못 올린 첨부를 대기열에 먼저 담는다 — 못 담았으면 초안을 버리지 않는다.
      if (!(await upload.flushFailedToQueue())) return "blocked";
      return qDraft.leaveAndSeal(upload.pendingRef.current.length);
    },
  }));

  const getActiveSection = () =>
    ed.sectionRef.current ? { id: ed.sectionRef.current.id, body_md: ed.sectionRef.current.body } : null;

  const handleBack = async () => {
    if (backingRef.current) return;
    backingRef.current = true;
    try {
      if (qDraft.isActive()) {
        qDraft.syncLiveEditorToStore();
        onBack();
        return;
      }
      await ed.flushRef.current();
      onBack();
    } finally {
      backingRef.current = false;
    }
  };

  if (!activeNote || !editor) return null;

  const note = activeNote.note;
  const conflictHere = !!save.saveConflict && save.saveConflict.noteId === note.id;
  const conflictSectionName = conflictHere
    ? activeNote.sections.find((s) => s.id === save.saveConflict!.sectionId)?.name?.trim() || undefined
    : undefined;
  // activeBodyEmpty 는 700ms 자동저장 디바운스 뒤에야 움직여서 연달아 치는 동안 낡는다. 그래서 이 값만으로 프리셋 줄을
  // 그리지 않는다 — 독 슬롯이 살아 있는 에디터 문서(editor.isEmpty)로 한 번 더 거르고(dockSlotKind), 칠하는 길목
  // (useMobileCapturePreset::applyCapturePreset)도 비었는지 다시 본다. 뱃지 줄 숨김(위)만 이 낡은 값을 그대로 따른다.
  const showPresets = capture && shouldShowCapturePresets(activeBodyEmpty, capturePreset.presetApplied);
  const textSection = !ed.diagramSection && !ed.sheetSection && !ed.htmlSection && !ed.unsupportedSection;
  // 스피드 다이얼의 네 동작(녹음·사진·파일 첨부·AI) — 텍스트 섹션은 떠 있는 FAB 가, 관계도·시트는 독 슬롯의 ＋ 가 같은 것을 부른다.
  // 사진은 탭 핸들러 안에서 동기로 input.click() 까지 가야 한다(MobileSpeedDial::choose) — 상태를 거치지 않는다.
  // AI 는 예전 독 오른쪽 ✨ 버튼이 옮겨 온 것(오너 2026-10-10) — 같은 시트를 연다.
  const speedDial = {
    onOpenVoice: () => setVoiceOpen(true),
    onPickPhoto: () => attachSheetRef.current?.pickGallery(),
    onOpenAttach: () => setAttachSheetOpen(true),
    onOpenAi: () => {
      setAiSheetOpen(true);
      if (!offline) probeAiNow();
    },
    aiReady: aiReady && !offline && !qDraft.active,
  };
  // Falls back to last active section / last section the same way desktop's resolveActiveSection does.
  const trackedSectionId =
    (ed.activeSectionId && activeNote.sections.some((s) => s.id === ed.activeSectionId) ? ed.activeSectionId : null) ??
    (ed.sectionRef.current?.id && activeNote.sections.some((s) => s.id === ed.sectionRef.current!.id) ? ed.sectionRef.current!.id : null);
  const currentSectionId =
    trackedSectionId ?? pickInitialSection(activeNote.note.id, activeNote.sections)?.id ?? null;

  return (
    <>
      <div className="mobile-note-header">
        <button
          type="button"
          className="mobile-iconbtn"
          onClick={() => void handleBack()}
          aria-label={t("mobile.back")}
        >
          <IconArrowLeft size={18} strokeWidth={2} />
        </button>
        <div className="mobile-note-header-meta">
          <div className="mobile-note-title-row">
            <input
              className="mobile-note-title-input"
              value={storedTitleOrEmpty(note.title)}
              placeholder={t("note.untitled_note")}
              onChange={(e) => {
                if (qDraft.isActive()) patchDraftMeta({ title: e.target.value });
                else setTitle(e.target.value);
              }}
            />
            <MobileSaveStatus queueSaveState={qDraft.active ? qDraft.saveState : null} />
          </div>
        </div>
        <button type="button" className="mobile-iconbtn" aria-label={t("mobile.note_info_title")} aria-haspopup="dialog" onClick={() => setInfoOpen(true)}>
          <svg className="mobile-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></svg>
        </button>
      </div>
      {infoOpen && <MobileNoteInfoSheet detail={activeNote} onClose={() => setInfoOpen(false)} />}

      {!qDraft.active && (
        <MobileSaveBanner
          savedState={save.savedState}
          conflictHere={conflictHere}
          conflictSectionName={conflictSectionName}
          leaving={save.leaveProceed !== null}
          isBodyUnsaved={() => save.bodyUnsavedRef.current}
          pending={upload.pending}
          retrying={save.retrying}
          onRetryUpload={upload.retryUpload}
          onRetrySave={() => void save.handleRetrySave()}
          onLeaveAnyway={() => void save.handleLeaveAnyway()}
          onConflict={(mode) => void save.handleConflict(mode)}
        />
      )}

      {stash.stash && (
        <MobileStashRecoveryBanner
          key={stash.stash.id}
          count={stash.count}
          busy={stash.busy}
          onInsert={() => void stash.insert(stash.stash!)}
          onDiscard={() => stash.discard(stash.stash!)}
        />
      )}

      {/* 충돌·저장 실패 배너가 떠 있는 동안은 K1 배너를 숨긴다 — [불러오기]는 저장 못 한 글 앞에서 무반응이라 헷갈린다(감사 M-19). */}
      {save.remoteChangedNoteId === note.id && !conflictHere && save.savedState !== "failed" && (
        <MobileRemoteChangeBanner onReload={() => void save.handleReloadRemoteChange()} />
      )}

      {/* 새 노트(+ 진입)·기존 노트 모두 제목 아래 1줄 컴팩트 메타데이터를 항상 표시(탭하면 2줄 확장). */}
      <MobileNoteBadges
        year={note.year}
        month={note.month}
        day={note.day}
        status={note.status}
        region={note.region}
        customStatuses={customStatuses}
        uiLang={uiLang}
        offlineDraft={qDraft.active}
        collapseTrigger={badgesCollapseRev}
        setYear={(y) => {
          if (qDraft.isActive()) patchDraftMeta({ year: y });
          else setNoteYear(y);
        }}
        setEventPrecision={(m, d) => {
          if (qDraft.isActive()) patchDraftMeta({ month: m, day: d });
          else void setEventPrecision(m, d);
        }}
        setStatus={(s) => void setStatus(s)}
        setRegion={(r) => {
          if (qDraft.isActive()) patchDraftMeta({ region: r });
          else void setRegion(r);
        }}
        setLocation={(lat, lng) => {
          if (qDraft.isActive()) patchDraftMeta({ lat, lng });
          else void setLocation(lat, lng);
        }}
        remind={note.remind ?? false}
        startTime={note.start_time ?? null}
        endTime={note.end_time ?? null}
        remindOffsetMin={note.remind_offset_min ?? null}
        rrule={note.rrule ?? null}
        setRemind={(r) => void setRemind(r)}
        setSchedule={(patch) => void setSchedule(patch)}
      />

      <MobileSectionStrip
        sections={activeNote.sections}
        currentSectionId={currentSectionId}
        onSelect={(s) => void ed.switchSection(s)}
        onRename={ops.renameSection}
        onMove={ops.reorderSection}
        onDelete={ops.deleteSection}
        onAddText={ops.addTextSection}
        onAddDiagram={() => void ops.addDiagramSection(t("mobile.write_kind_diagram"), starterBody("diagram"))}
        onAddSheet={ops.addSheetSection}
        onAddHtml={(k, name) => ops.addHtmlSection(k, name, starterBody(k))}
      />

      <MobileInputChips chips={inputChips} />

      {/* 사람이 고쳐 요약 갱신이 멈춘 위키 주제 — 데스크톱 더보기 메뉴와 같은 훅·커맨드(useWikiNoteRole.resume). 실패는 call() 이 토스트. */}
      {wiki.stalled && (
        <div className="mobile-remote-banner card" data-testid="mobile-summary-resume">
          <button type="button" className="mobile-remote-banner-action" onClick={() => void wiki.resume()}>
            {t("brain.summary_resume")}
          </button>
        </div>
      )}

      {qDraft.active && offlineSavedAt == null && (
        <div className="mobile-readonly-banner" role="status" data-testid="mobile-queue-draft-banner">
          {t("mobile.queue_writing")}
        </div>
      )}
      {offlineSavedAt != null && (
        <div className="mobile-readonly-banner" role="status" data-testid="offline-readonly">
          {t("mobile.offline_readonly", { when: syncAgoOf(offlineSavedAt) })}
        </div>
      )}
      {ed.readOnly && offlineSavedAt == null && (
        <div className="mobile-readonly-banner">
          {t(wiki.isIndex ? "brain.index_band" : activeNote.note.content_locked ? "editor.content_locked_tooltip" : "mobile.readonly_hint")}
        </div>
      )}

      {/* Positioning root for the FAB: the scrolling body-wrap (MobileNoteBody) can't be it — the FAB must not
          scroll away with the text. Both fill the column the body used to fill on its own.
          data-fab: 떠 있는 FAB 는 텍스트 섹션에만 있다. 관계도·시트는 ＋ 가 독 슬롯으로 가서(아래) 본문 아래 패딩을 안 남긴다. */}
      <div className="mobile-note-stage" data-fab={textSection ? "float" : "dock"} ref={setStageEl}>
        <MobileNoteBody
          editor={editor}
          diagramSection={ed.diagramSection}
          sheetSection={ed.sheetSection}
          htmlSection={ed.htmlSection}
          unsupportedSection={ed.unsupportedSection}
          offlineReadOnly={offlineSavedAt != null || qDraft.active}
          readOnly={ed.readOnly}
          sectionRef={ed.sectionRef}
          attachments={activeNote.attachments}
          pending={upload.pending}
          onRetryUpload={upload.retryUpload}
          onRemovePending={upload.removePending}
          onInsertImage={textSection && !ed.readOnly && offlineSavedAt == null ? insertImageIntoBody : undefined}
          voiceRow={voice.voiceRow}
          onOpenNote={onOpenNote}
          scrollRef={setScrollEl}
        />
        {textSection && <MobileNoteFab {...speedDial} scrollEl={scrollEl} />}
        {/* 날짜·지역 제안 — 감지된 문장 위에 뜨는 말풍선. 문서 밖 오버레이라 스크롤하는 본문 안이 아니라 이 상자 안(FAB 옆)에
            둔다. 칩 줄(아래)·독과 달리 레이아웃 높이를 먹지 않는다. */}
        <MobileNudgeBubble editor={editor} model={nudgeBubble} stage={stageEl} scroll={scrollEl} />
      </div>

      {/* 입력 감지 칩 줄(링크·#태그만) — 본문 바로 아래·독 위라 키보드가 열려도 키보드 위에 남는다(.mobile-nudge-row).
          날짜·지역 제안은 위 말풍선(MobileNudgeBubble)이 문장 위에서 맡는다. */}
      <MobileInputChips chips={nudgeChips} variant="nudge" />

      {/* Dock — ALWAYS, on both entry points (owner feedback 2026-07-30 item 1). The dynamic tool slot
          (capture presets while the capture is empty → formatting once there is content → image size when an
          image is selected → the ＋ speed dial on 관계도/시트). ✨ and 저장하기 are gone from here (owner 2026-10-10). */}
      <MobileNoteActionBar
        slot={
          <MobileDockSlot
            editor={editor}
            textSection={textSection}
            readOnly={ed.readOnly}
            showPresets={showPresets}
            customPresets={customPresets}
            todoBodyMd={TODO_PRESET_BODY_MD}
            aiReady={aiReady}
            onApplyPreset={(req) => void capturePreset.applyCapturePreset(req)}
            onGenerateAi={capturePreset.generateAiPreset}
            speedDial={speedDial}
          />
        }
      />

      <MobileAiSheet
        open={aiSheetOpen}
        onClose={() => setAiSheetOpen(false)}
        getActiveSection={getActiveSection}
        insertSection={ops.insertSection}
        activeSectionKind={ed.diagramSection ? "diagram" : ed.sheetSection ? "sheet" : ed.htmlSection ? "page" : "text"}
        replaceSection={ed.diagramSection ? ops.replaceDiagramSource : ed.sheetSection ? ops.replaceSheetSource : undefined}
        onOpenSettings={onOpenSettings}
      />

      <MobileAttachSheet
        ref={attachSheetRef}
        open={attachSheetOpen}
        onClose={() => setAttachSheetOpen(false)}
        onPick={upload.onFilesPicked}
      />

      <MobileVoiceRecorder
        open={voiceOpen}
        onClose={() => setVoiceOpen(false)}
        onFinished={upload.onVoiceFinished}
        // 완료 뒤 결과 단계(올리기 → 받아 적기 → 미리보기)를 같은 시트에서 — 일은 두 훅이 쥐고 시트는 읽기만 한다.
        stageOf={(file) => voice.stageOf(upload.voiceUploadOf(file))}
        getPosition={getVoicePosition}
      />

    </>
  );
});

/**
 * 제목 줄 오른쪽 끝의 옅은 저장 상태(오너 2026-10-10, 저장하기 버튼 대신) — 저장 중… / 저장됨 / 저장 안 됨.
 * 같은 `savedState`(stores/notesActive) 를 읽는다: 타이핑하면 onUpdate 가 곧바로 "saving", 700ms 디바운스 뒤 flush 가
 * "saved"/"failed". 실패의 설명·[다시 시도]는 여전히 V5 배너(MobileSaveBanner)가 맡고, 여기는 한 단어뿐이다.
 *
 * 자기 컴포넌트로 뺀 이유: 스토어 구독을 MobileNote 의 조기 반환 위 훅 목록에 하나 더 얹지 않으려고(함정 1), 그리고 이 글자만
 * 다시 그리려고. 초안(아직 노트가 아님)이 "saved" 인 동안은 아무것도 안 그린다 — 저장된 게 없는데 "저장됨" 이라고 하면 거짓이다.
 * 낭독기 알림(aria-live)은 일부러 없다: 키를 칠 때마다 "저장 중" 을 읽게 된다. 실패는 배너가 알린다.
 */
function MobileSaveStatus({ queueSaveState = null }: { queueSaveState?: QueueSaveState | null }) {
  const savedState = useNotesStore((s) => s.savedState);
  const draft = useNotesStore((s) => s.activeDraft);
  if (queueSaveState !== null) {
    if (queueSaveState === "idle") return null;
    const label =
      queueSaveState === "saving"
        ? t("mobile.save_status_saving")
        : queueSaveState === "failed"
          ? t("mobile.save_status_failed")
          : t("mobile.write_state_saved");
    return (
      <span className="mobile-save-status" data-testid="mobile-save-status" data-state={queueSaveState}>
        {label}
      </span>
    );
  }
  if (draft && savedState === "saved") return null;
  const label =
    savedState === "saving"
      ? t("mobile.save_status_saving")
      : savedState === "failed"
        ? t("mobile.save_status_failed")
        : t("mobile.save_status_saved");
  return (
    <span className="mobile-save-status" data-testid="mobile-save-status" data-state={savedState}>
      {label}
    </span>
  );
}
