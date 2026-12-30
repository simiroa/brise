import { describe, expect, it, vi, beforeEach } from "vitest";
import type { BrainProposal } from "../lib/commands.gen";

const actions = vi.hoisted(() => ({
  markReviewDone: vi.fn(async () => true),
  resolveMetaOverwrite: vi.fn(async () => true),
  resolveTrial: vi.fn(async () => true),
}));

vi.mock("../lib/brainProposalActions", () => actions);

import { executeReviewOption, mapProposalToReviewCard } from "./mobileReviewModel";

const baseProposal = (over: Partial<BrainProposal>): BrainProposal => ({
  kind: "review",
  id: "p1",
  title: "회의록",
  note_id: "n1",
  keep_id: null,
  keep_title: null,
  drop_id: null,
  drop_title: null,
  folder_id: null,
  reason: null,
  line: null,
  key: null,
  ...over,
});

beforeEach(() => {
  actions.markReviewDone.mockClear();
  actions.resolveMetaOverwrite.mockClear();
  actions.resolveTrial.mockClear();
});

describe("mobileReviewModel", () => {
  it("일반 확인 필요(review) 카드는 원격 처리 가능(done)으로 매핑하고 markReviewDone 을 부른다", async () => {
    const card = mapProposalToReviewCard(baseProposal({ kind: "review", id: "r1", note_id: "n10", flag: "unsure" }));
    expect(card.canActRemote).toBe(true);
    expect(card.type).toBe("yesno");
    expect(card.noteId).toBe("n10");
    expect(card.options.map((o) => o.id)).toEqual(["done"]);

    const ok = await executeReviewOption(card, "done");
    expect(ok).toBe(true);
    expect(actions.markReviewDone).toHaveBeenCalledWith("n10");
  });

  it("메타 덮어쓰기 제안이 있는 review 카드는 accept/dismiss 두 선택지로 매핑한다", async () => {
    const card = mapProposalToReviewCard(
      baseProposal({
        kind: "review",
        id: "r2",
        note_id: "n20",
        meta_overwrite: [{ suggestion_id: "s1", field: "date", current: "2026-11-01", proposed: "2026-11-02" }],
      }),
    );
    expect(card.canActRemote).toBe(true);
    expect(card.options.map((o) => o.id)).toEqual(["dismiss", "accept"]);
    expect(card.detailLines.length).toBe(1);

    await executeReviewOption(card, "accept");
    expect(actions.resolveMetaOverwrite).toHaveBeenCalledWith("n20", ["s1"], "accepted");

    await executeReviewOption(card, "dismiss");
    expect(actions.resolveMetaOverwrite).toHaveBeenCalledWith("n20", ["s1"], "dismissed");
  });

  it("시험 운행(trial) 카드는 resolveTrial 로 연결된다", async () => {
    const card = mapProposalToReviewCard(
      baseProposal({
        kind: "trial",
        id: "t1",
        note_id: "n30",
        trial: { suggestion_id: "ts1", role_name: "정리", move_to: "기록", fields: ["date"] },
      }),
    );
    expect(card.canActRemote).toBe(true);
    expect(card.detailLines.length).toBe(2);

    await executeReviewOption(card, "accept");
    expect(actions.resolveTrial).toHaveBeenCalledWith("ts1", "accepted");

    await executeReviewOption(card, "dismiss");
    expect(actions.resolveTrial).toHaveBeenCalledWith("ts1", "dismissed");
  });

  it("merge 와 rule 카드는 http:false 이므로 readonly(canActRemote=false) 로 내려간다", async () => {
    const mergeCard = mapProposalToReviewCard(
      baseProposal({ kind: "merge", id: "m1", keep_id: "k1", keep_title: "원본", drop_id: "d1", drop_title: "중복" }),
    );
    expect(mergeCard.canActRemote).toBe(false);
    expect(mergeCard.type).toBe("readonly");
    expect(mergeCard.noteId).toBe("k1");
    expect(mergeCard.title).toBe("원본 ← 중복");
    expect(await executeReviewOption(mergeCard, "accept")).toBe(false);

    const ruleCard = mapProposalToReviewCard(
      baseProposal({ kind: "rule", id: "ru1", title: "기록", line: "요약은 짧게", reason: "long" }),
    );
    expect(ruleCard.canActRemote).toBe(false);
    expect(ruleCard.noteId).toBeNull();
    expect(ruleCard.detailLines.length).toBe(1);
    expect(await executeReviewOption(ruleCard, "accept")).toBe(false);
  });
});
