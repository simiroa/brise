import { call } from "./invoke";

/**
 * 추가 프로필(`ai_profiles`) 쓰기의 유일한 관문 — 설정에서 **지금 값을 읽어** 고치고 통째로 저장한다.
 * 화면이 들고 있는 목록으로 덮으면 다른 필드(대체 모델·하루 한도 등 이 화면이 모르는 필드)나 다른 줄의 변경이 사라진다.
 * 그래서 항목은 항상 펼쳐(`{...항목, ...patch}`) 모르는 필드를 지킨다. 두 저장이 겹쳐도 읽기→쓰기가 어긋나지 않게 줄을 세운다.
 * 사용자 행동이라 `call()` — 실패는 토스트 뒤 reject, 호출자가 화면을 되돌린다.
 */
type RawProfile = Record<string, unknown>;

let queue: Promise<unknown> = Promise.resolve();

export function mutateAiProfiles(fn: (raw: RawProfile[]) => RawProfile[]): Promise<void> {
  const run = async () => {
    const r = await call<{ settings: Record<string, unknown> }>("settings_get_all");
    if (!r?.settings || typeof r.settings !== "object") throw new Error("settings_get_all: no settings");
    const cur = r.settings.ai_profiles;
    const raw = Array.isArray(cur) ? (cur as RawProfile[]) : [];
    await call("settings_set", { entries: { ai_profiles: fn(raw) } });
  };
  const p = queue.then(run, run);
  // silent-ok: 줄 유지용 꼬리 — 실패는 반환한 p 로 호출자에게 그대로 간다.
  queue = p.then(
    () => undefined,
    () => undefined,
  );
  return p;
}

/** 한 항목의 일부 필드만 바꾼다. 항목이 없으면(다른 기기에서 지웠다) 던진다. */
export function patchAiProfile(id: string, patch: RawProfile): Promise<void> {
  return mutateAiProfiles((raw) => {
    if (!raw.some((p) => p.id === id)) throw new Error("ai_profile_missing");
    return raw.map((p) => (p.id === id ? { ...p, ...patch } : p));
  });
}
