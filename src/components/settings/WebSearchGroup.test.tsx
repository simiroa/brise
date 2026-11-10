import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { WebSearchGroup } from "./WebSearchGroup";

let db: Record<string, unknown> = {};
const callMock = vi.fn(async (cmd: string, args?: { entries?: Record<string, unknown> }) => {
  if (cmd === "settings_get_all") return { settings: JSON.parse(JSON.stringify(db)) };
  if (cmd === "settings_set") {
    Object.assign(db, args!.entries);
    return undefined;
  }
  if (cmd === "web_search_test") return { ok: true, backend: "tavily", count: 3 };
  return undefined;
});
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...(a as [string, never])),
  callSilent: (...a: unknown[]) => callMock(...(a as [string, never])),
  emitNotice: vi.fn(),
}));
const browser = vi.hoisted(() => ({ on: false }));
vi.mock("../../lib/env", async (orig) => ({ ...(await orig<typeof import("../../lib/env")>()), isBrowser: () => browser.on }));

beforeEach(() => {
  db = { web_search_provider: "tavily", web_search_creds: { tavily: "tvly-1" } };
  callMock.mockClear();
  browser.on = false;
});

describe("WebSearchGroup", () => {
  it("shows the saved provider's key masked, saves key on blur, and tests the connection", async () => {
    render(<WebSearchGroup />);
    const key = (await screen.findByTestId("settings-web-key-tavily")) as HTMLInputElement;
    expect(key.type).toBe("password");
    await waitFor(() => expect(key.value).toBe("tvly-1"));
    fireEvent.change(key, { target: { value: "tvly-2" } });
    fireEvent.blur(key);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { web_search_creds: { tavily: "tvly-2" } } }));
    fireEvent.click(screen.getByTestId("settings-web-test"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("web_search_test", { provider: "tavily", creds: { tavily: "tvly-2" } }),
    );
    expect((await screen.findByTestId("settings-web-test-result")).textContent).toContain("3");
  });

  it("renders nothing in browser mode", () => {
    browser.on = true;
    const { container } = render(<WebSearchGroup />);
    expect(container.textContent).toBe("");
  });
});
