import { emit } from "@tauri-apps/api/event";
import { callSilent } from "./invoke";

/**
 * 보조 창(섹션·활동 이력·브리핑)에서 "이 노트를 본 창에서 열어라" 요청. 본 창이 트레이로 숨어 있어도 보이게 `pet_open_main`(트레이 "열기"와 같은 경로 +
 * 본 창에 "pet-open-note" 이벤트)으로 보낸다 — 예전엔 이벤트만 쏴서 숨은 본 창이 혼자 노트를 열고 사용자는 아무 변화도 못 봤다(W11).
 * 커맨드가 실패하면(기록은 callSilent 가 남긴다) 이벤트만이라도 보낸다. 채널 이름("pet-open-note")은 App.tsx 가 듣고 있어 바꾸지 않는다.
 * 이 창의 스토어로 노트를 열면 안 된다 — 창마다 zustand 스토어가 따로다. 가볍게 유지: 스토어 import 금지.
 */
export async function requestOpenNoteInMain(noteId: string): Promise<void> {
  try {
    await callSilent("pet_open_main", { note_id: noteId });
  } catch {
    await emit("pet-open-note", { note_id: noteId });
  }
}

/**
 * 보조 창·브리프에서 "새 노트" — 본 창을 띄운 뒤 펫 더블클릭 "new_note" 와 같은 채널("pet-action-new-note", App.tsx 가 기존 Ctrl+N 경로 newNote())로 보낸다.
 * 새 커맨드 없음. 본 창이 막 떠서 듣기 전일 수 있어 PetApp 과 같은 200ms 를 둔다.
 */
export async function requestNewNoteInMain(): Promise<void> {
  await callSilent("pet_open_main", {}).catch(() => {}); // silent-ok: 실패 기록은 callSilent 가 남긴다 — 이벤트는 그래도 쏜다(이미 떠 있는 본 창이면 닿는다)
  setTimeout(() => void emit("pet-action-new-note"), 200);
}
