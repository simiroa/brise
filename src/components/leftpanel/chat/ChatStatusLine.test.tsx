import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const callSilent = vi.fn();
vi.mock("../../../lib/invoke", () => ({ callSilent: (...a: unknown[]) => callSilent(...a) }));

import { ChatStatusLine } from "./ChatStatusLine";

const on = { enabled: true, pending: 0 } as never;
const sum = (o: object) => ({ material: 0, record: 0, topics: 0, links: 0, pending: 0, needs_review: 0, unverified: 0, ...o });

describe("ChatStatusLine", () => {
  it("drops zero counts, keeps each definition as a tooltip, and hides itself when nothing is left", async () => {
    callSilent.mockResolvedValueOnce(sum({ record: 3, pending: 17 }));
    const { rerender } = render(<ChatStatusLine status={on} workspaceId="w" refreshKey={1} />);
    const line = await screen.findByTestId("chat-status-line");
    expect(line.textContent).not.toMatch(/0/);
    expect(line.textContent).toContain("3");
    expect(line.textContent).toContain("17");
    expect(line.querySelectorAll(".bsc__chip")).toHaveLength(2);
    expect(line.querySelector("[data-key=record]")?.getAttribute("title")).toContain("3");
    callSilent.mockResolvedValueOnce(sum({}));
    rerender(<ChatStatusLine status={on} workspaceId="w" refreshKey={2} />);
    await waitFor(() => expect(screen.queryByTestId("chat-status-line")).toBeNull());
  });
});
