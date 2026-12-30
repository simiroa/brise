import { describe, it, expect } from "vitest";
import { diagNoticeMessage, diagNoticeTitle, publishDiagNotice } from "./diagNotices";
import { resetFrameNoticesForTests, useFrameNotices } from "./frameNotices";
import { useSettingsStore } from "../stores/settings";

describe("diagNoticeMessage — 스왑 실패 알림(backup.rs::swap_live_state)", () => {
  const notice = (code: string) => ({
    feature: "backup",
    code,
    params: { op: "restore", snapshot: "brise-20261028T000000000000-ab12cd34.db" },
    ts: "2026-10-28T00:00:00Z",
  });

  it("db_connection_lost·swap_recovery_failed 는 공용 문구가 아니라 재시작 안내와 스냅샷 이름을 담는다", () => {
    for (const uiLang of ["ko", "en", "fr"] as const) {
      useSettingsStore.setState({ uiLang } as never);
      for (const code of ["db_connection_lost", "swap_recovery_failed"]) {
        const msg = diagNoticeMessage(notice(code));
        expect(msg).toContain("brise-20261028T000000000000-ab12cd34.db");
        expect(msg).not.toContain("backup/"); // diag_notice_generic("…(backup/code)") 로 떨어지지 않았다
        expect(msg).not.toContain("{{");
      }
    }
  });

  it("저장 유실·트레이 실패 알림은 공용 문구로 떨어지지 않는다", () => {
    for (const uiLang of ["ko", "en", "fr"] as const) {
      useSettingsStore.setState({ uiLang } as never);
      for (const code of ["unsaved_edits_lost", "tray_create_failed"]) {
        expect(diagNoticeMessage(notice(code))).not.toContain(code);
      }
    }
  });

  it("모르는 code 는 여전히 공용 문구", () => {
    useSettingsStore.setState({ uiLang: "en" } as never);
    expect(diagNoticeMessage(notice("something_else"))).toContain("backup/something_else");
  });
});

describe("publishDiagNotice — 앱 알림 행(AUDIT-2026-11-27 A1)", () => {
  const notice = (code: string, params: Record<string, string> = {}) => ({ feature: "worker", code, params, ts: "2026-11-27T00:00:00Z" });

  it("모든 진단 알림은 ko/en/fr 에서 짧은 title 을 갖는다(unsaved_edits_lost 포함)", () => {
    const codes = [
      "db_restored_from_backup",
      "worker_stopped",
      "db_connection_lost",
      "swap_recovery_failed",
      "unsaved_edits_lost",
      "tray_create_failed",
      "chat_plan_rollback_incomplete",
      "unknown_code",
    ];
    for (const uiLang of ["ko", "en", "fr"] as const) {
      useSettingsStore.setState({ uiLang } as never);
      for (const code of codes) {
        const title = diagNoticeTitle({
          feature: "worker",
          code,
          params: { worker: "schedule" },
          ts: "2026-11-27T00:00:00Z",
        });
        expect(title.length).toBeGreaterThan(0);
        expect(title).not.toContain("common.diag_title_");
        expect(title).not.toContain("{{");
      }
    }
    useSettingsStore.setState({ uiLang: "ko" } as never);
    expect(diagNoticeTitle(notice("unsaved_edits_lost"))).toBe("저장 안 된 편집이 있을 수 있어요");
  });

  it("중대한 알림은 벨에 남고(작업자마다 한 행), 하루 안내는 토스트로 끝난다", () => {
    resetFrameNoticesForTests();
    publishDiagNotice(notice("worker_stopped", { worker: "schedule" }));
    publishDiagNotice(notice("worker_stopped", { worker: "collect" }));
    publishDiagNotice(notice("review_digest", { n: "3" }));
    const items = useFrameNotices.getState().notices;
    expect(items.map((n) => n.key)).toEqual(["diag:worker_stopped:schedule", "diag:worker_stopped:collect"]);
    expect(items.every((n) => !!n.title)).toBe(true);
  });
});
