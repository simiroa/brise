import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ProposedRole } from "../../lib/commands.gen";
import { RoleProposalModal } from "./RoleProposalModal";

const callMock = vi.fn(
  async (_cmd: string, _args?: Record<string, unknown>) => undefined,
);
vi.mock("../../lib/invoke", () => ({
  call: (cmd: string, args?: Record<string, unknown>) => callMock(cmd, args),
  callSilent: (cmd: string, args?: Record<string, unknown>) =>
    callMock(cmd, args),
}));

const existing: ProposedRole = {
  id: "r1",
  kind: "move",
  name: "있던 것",
  instruction: "",
  condition: "영수증",
  trigger_kind: "arrive",
  trigger: {},
  scope: { roles: ["source"] },
  result: {},
  config: {},
  grade_overrides: {},
} as ProposedRole;

describe("RoleProposalModal — [+ 액션 추가]", () => {
  it("미리 채운 기존 줄은 × 도 없고 적용에도 실리지 않는다(추가는 더하기만 — 2026-11-17 감사: × 가 카드를 지웠다)", async () => {
    const onApplied = vi.fn();
    render(
      <RoleProposalModal
        workspaceId="w1"
        mode="add"
        initial={[existing]}
        folders={[]}
        onClose={() => {}}
        onApplied={onApplied}
      />,
    );
    expect(screen.getAllByTestId("proposal-line")).toHaveLength(1);
    expect(screen.queryByTestId("proposal-remove")).toBeNull();
    await userEvent.click(screen.getByTestId("proposal-apply"));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    const apply = callMock.mock.calls.find(
      (c) => c[0] === "brain_apply_roles",
    )!;
    expect(apply[1]).toMatchObject({
      workspace_id: "w1",
      start: false,
      defs: [],
    });
  });
});
