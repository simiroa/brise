import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./invoke", () => ({ registerFlush: () => () => {}, flushAll: vi.fn(), emitNotice: vi.fn(), call: vi.fn(), callSilent: vi.fn() }));
vi.mock("./diag", () => ({ reportFallback: vi.fn() }));

import { proposeChatChip, proposeRunFromText } from "./chatScheduleProposal";
import { runSummary } from "./chatSchedule";
import { useSettingsStore } from "../stores/settings";

beforeEach(() => useSettingsStore.setState({ uiLang: "ko" }));

// 2026-11-02(월) 정오.
const NOW = new Date(2026, 10, 2, 12, 0, 0);

describe("예약 실행 제안(W8) vs 일정 칩(W2) — 친 글 하나에 칩 하나", () => {
  it("반복 + 실행 어휘(보고서) → [예약 만들기]: 이름·프롬프트·rrule·시각", () => {
    const r = proposeRunFromText("매일 8시에 정치·경제 보고서 만들어줘", "ko", NOW);
    expect(r).toMatchObject({ rrule: "FREQ=DAILY", time: "08:00", timeGuessed: true, start: "2026-11-02" });
    expect(r?.prompt).toContain("정치·경제 보고서 만들어");
    expect(r?.prompt).not.toMatch(/매일|8시/);
    expect(r?.name).toBe("정치·경제 보고서");
    expect(proposeChatChip("매일 8시에 정치·경제 보고서 만들어줘", "ko", NOW)).toEqual({ run: r });
  });

  it("'알려줘'만으로는 실행이 아니다 — 알림 일정은 일정 칩, 내용어(뉴스)가 있으면 예약", () => {
    expect(proposeRunFromText("매일 아침 9시에 약 먹으라고 알려줘", "ko", NOW)).toBeNull();
    expect(proposeChatChip("매일 아침 9시에 약 먹으라고 알려줘", "ko", NOW)).toMatchObject({ schedule: { rrule: "FREQ=DAILY", startTime: "09:00", remind: true } });
    expect(proposeRunFromText("매일 아침 8시에 경제 뉴스 알려줘", "ko", NOW)).toMatchObject({ rrule: "FREQ=DAILY", time: "08:00" });
  });

  it("매주 + 정리해 → 주간 예약", () => {
    const r = proposeRunFromText("매주 월요일 오전 9시에 지난주 노트 정리해줘", "ko", NOW);
    expect(r).toMatchObject({ rrule: "FREQ=WEEKLY;BYDAY=MO", time: "09:00" });
    expect(r?.timeGuessed).toBeUndefined();
  });

  it("실행 어휘가 없으면 일정 칩(W2) 그대로", () => {
    const chip = proposeChatChip("매주 월요일 10시 팀 회의 등록해줘", "ko", NOW);
    expect(chip && "schedule" in chip ? chip.schedule.rrule : null).toBe("FREQ=WEEKLY;BYDAY=MO");
  });

  it("반복이 없으면 예약이 아니다 — 한 번짜리 보고서 요청엔 칩 없음", () => {
    expect(proposeRunFromText("내일 8시에 보고서 만들어줘", "ko", NOW)).toBeNull();
    expect(proposeRunFromText("오늘 정치 뉴스 보고서 만들어줘", "ko", NOW)).toBeNull();
  });

  it("영어·프랑스어는 예약 제안이 없다(rrule 파서가 한국어뿐)", () => {
    expect(proposeRunFromText("every day at 8am make a news report", "en", NOW)).toBeNull();
  });

  it("요약 줄 — 이름 · 반복 시각(추정 표시)", () => {
    expect(runSummary({ name: "보고서", rrule: "FREQ=DAILY", time: "08:00" })).toBe("보고서 · 매일 08:00");
  });
});
