// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AttachmentsEmptyState } from "../attachments/AttachmentsEmptyState";
import { RelatedEmptyState } from "../attachments/RelatedEmptyState";
import { OnboardingFirstScreen } from "../onboarding/OnboardingFirstScreen";
import { useFeatureBriefStore } from "../../stores/featureBrief";

const noop = () => {};

describe("빈 상태 · 온보딩 안내 손잡이", () => {
  beforeEach(() => useFeatureBriefStore.getState().close());

  it("첨부 빈 상태 링크 → notebook 안내", () => {
    render(<AttachmentsEmptyState onAddFile={noop} onAddNote={noop} onAddLink={noop} onPasteClipboard={noop} />);
    fireEvent.click(screen.getByTestId("attachments-empty-guide"));
    expect(useFeatureBriefStore.getState().activeId).toBe("notebook");
  });

  it("관련 빈 상태 링크 → notebook 안내", () => {
    render(<RelatedEmptyState onAddInternal={noop} />);
    fireEvent.click(screen.getByTestId("related-empty-guide"));
    expect(useFeatureBriefStore.getState().activeId).toBe("notebook");
  });

  it("온보딩 첫 화면에 notebook 도해가 인라인", () => {
    render(
      <OnboardingFirstScreen notebookName="a" notebookNameLive="a" hasOwnName={false} starting={false}
        onNameChange={noop} onShuffleName={noop} onKeepName={noop} onStartBlank={noop} onImport={noop} onSetup={noop} />,
    );
    expect(screen.getByTestId("concept-figure-notebook")).toBeTruthy();
  });
});
