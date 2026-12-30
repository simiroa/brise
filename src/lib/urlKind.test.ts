import { describe, it, expect } from "vitest";
import { extractGitHubCardTarget, extractYouTubeVideoId, parseLinkCardTarget } from "./urlKind";

describe("urlKind (Q6 link card targets)", () => {
  it("extracts YouTube video IDs from watch, youtu.be, and /shorts/ URLs cleanly", () => {
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://m.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://youtu.be/dQw4w9WgXcQ?si=xyz")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://youtube.com/shorts/dQw4w9WgXcQ/")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");

    expect(extractYouTubeVideoId("https://www.youtube.com/@tauri-apps")).toBeNull();
    expect(extractYouTubeVideoId("https://evil.youtube.com.attacker.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=bad!")).toBeNull();
    expect(extractYouTubeVideoId("javascript:alert(1)")).toBeNull();
  });

  it("extracts GitHub repo, issue, and PR targets and rejects reserved or extra paths", () => {
    expect(extractGitHubCardTarget("https://github.com/tauri-apps/tauri")).toEqual({
      provider: "github",
      owner: "tauri-apps",
      repo: "tauri",
      kind: "repo",
      canonicalUrl: "https://github.com/tauri-apps/tauri",
    });
    expect(extractGitHubCardTarget("https://github.com/tauri-apps/tauri/issues/42#issuecomment-1")).toEqual({
      provider: "github",
      owner: "tauri-apps",
      repo: "tauri",
      kind: "issue",
      number: "42",
      canonicalUrl: "https://github.com/tauri-apps/tauri/issues/42",
    });
    expect(extractGitHubCardTarget("https://www.github.com/vercel/next.js/pull/999")).toEqual({
      provider: "github",
      owner: "vercel",
      repo: "next.js",
      kind: "pr",
      number: "999",
      canonicalUrl: "https://github.com/vercel/next.js/pull/999",
    });

    expect(extractGitHubCardTarget("https://github.com/settings/profile")).toBeNull();
    expect(extractGitHubCardTarget("https://github.com/tauri-apps/tauri/tree/main")).toBeNull();
    expect(extractGitHubCardTarget("https://gist.github.com/user/1234")).toBeNull();
    expect(extractGitHubCardTarget("github.com/tauri-apps/tauri")).toBeNull();
  });

  it("parseLinkCardTarget requires explicit http(s) scheme and canonicalizes YouTube shorts/share links", () => {
    expect(parseLinkCardTarget("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toEqual({
      provider: "youtube",
      videoId: "dQw4w9WgXcQ",
      canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=abc")).toBe("abc");
    expect(parseLinkCardTarget("https://www.youtube.com/watch?v=abc")).toBeNull();
    expect(parseLinkCardTarget("youtube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseLinkCardTarget("https://example.com/article")).toBeNull();
  });
});
