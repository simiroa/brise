/**
 * URL의 세부 종류(유튜브 영상/채널 · 깃허브 저장소/이슈/PR 등)를 판별하는 순수 함수 모음 —
 * 여러 곳이 각자 정규식을 복제하던 것을 한 곳으로 모은다. Rust 쪽(`link_card::parse_target`,
 * `collect/mod.rs`)과 동일 판정 규칙을 유지해야 한다.
 */

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

const YOUTU_BE_HOSTS = new Set(["youtu.be", "www.youtu.be"]);
const YT_VIDEO_ID_RE = /^[0-9A-Za-z_-]{1,64}$/;

const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const GITHUB_RESERVED_FIRST = new Set([
  "about",
  "apps",
  "blog",
  "codespaces",
  "collections",
  "contact",
  "customer-stories",
  "enterprise",
  "events",
  "explore",
  "features",
  "issues",
  "join",
  "login",
  "marketplace",
  "new",
  "notifications",
  "organizations",
  "orgs",
  "password_reset",
  "pricing",
  "pulls",
  "readme",
  "search",
  "security",
  "sessions",
  "settings",
  "signup",
  "site",
  "sponsors",
  "topics",
  "trending",
  "users",
]);
const GH_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GH_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GH_NUMBER_RE = /^[0-9]{1,12}$/;

export type LinkCardTarget =
  | {
      provider: "youtube";
      videoId: string;
      canonicalUrl: string;
    }
  | {
      provider: "github";
      owner: string;
      repo: string;
      kind: "repo" | "issue" | "pr";
      number?: string;
      canonicalUrl: string;
    };

function parseWithOptionalHttpScheme(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  if (hasScheme && !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed;
  } catch {
    return null;
  }
}

/** youtube.com/watch?v=… · youtube.com/shorts/… · youtu.be/… 에서 영상 id를 뽑는다. 아니면 null. */
export function extractYouTubeVideoId(url?: string): string | null {
  if (!url || typeof url !== "string") return null;
  const parsed = parseWithOptionalHttpScheme(url);
  if (!parsed) return null;

  const host = parsed.hostname.toLowerCase();
  const segs = parsed.pathname.split("/").filter(Boolean);

  if (YOUTUBE_HOSTS.has(host)) {
    if (segs.length === 1 && segs[0] === "watch") {
      const id = parsed.searchParams.get("v");
      return id && YT_VIDEO_ID_RE.test(id) ? id : null;
    }
    if (segs.length === 2 && segs[0] === "shorts") {
      return YT_VIDEO_ID_RE.test(segs[1]) ? segs[1] : null;
    }
    return null;
  }

  if (YOUTU_BE_HOSTS.has(host)) {
    if (segs.length === 1 && YT_VIDEO_ID_RE.test(segs[0])) {
      return segs[0];
    }
    return null;
  }

  return null;
}

/** github.com/{owner}/{repo}[/issues|pull/{n}] 링크면 정규화 대상 반환. */
export function extractGitHubCardTarget(url?: string): Extract<LinkCardTarget, { provider: "github" }> | null {
  if (!url || typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!GITHUB_HOSTS.has(host)) return null;

  const segs = parsed.pathname.split("/").filter(Boolean);
  if (segs.length !== 2 && segs.length !== 4) return null;

  const [owner, repo] = segs;
  if (GITHUB_RESERVED_FIRST.has(owner.toLowerCase())) return null;
  if (!GH_OWNER_RE.test(owner) || !GH_REPO_RE.test(repo) || repo === "." || repo === "..") {
    return null;
  }

  if (segs.length === 2) {
    return {
      provider: "github",
      owner,
      repo,
      kind: "repo",
      canonicalUrl: `https://github.com/${owner}/${repo}`,
    };
  }

  if ((segs[2] === "issues" || segs[2] === "pull") && GH_NUMBER_RE.test(segs[3])) {
    return {
      provider: "github",
      owner,
      repo,
      kind: segs[2] === "issues" ? "issue" : "pr",
      number: segs[3],
      canonicalUrl: `https://github.com/${owner}/${repo}/${segs[2]}/${segs[3]}`,
    };
  }

  return null;
}

/** Q6 W4 링크 카드 대상 판별 — 스킴(http/https)이 명시된 유튜브 영상·깃허브 저장소/이슈/PR만 허용. */
export function parseLinkCardTarget(url?: string): LinkCardTarget | null {
  if (!url || typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;

  const videoId = extractYouTubeVideoId(trimmed);
  if (videoId && videoId.length >= 6 && videoId.length <= 20) {
    return {
      provider: "youtube",
      videoId,
      canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    };
  }
  return extractGitHubCardTarget(trimmed);
}

/**
 * `collect_resolve_youtube_channel`이 만든 채널 구독 피드 URL인지 — 저장된 유튜브 채널 소스는
 * kind='rss'로 보이므로(docs/COLLECT.md §1), 목록·통계에서 "이게 사실 유튜브 채널이다"를
 * 알아내는 유일한 신호는 이 URL 형태뿐이다.
 */
export function isYoutubeChannelFeedUrl(url?: string): boolean {
  if (!url || typeof url !== "string") return false;
  try {
    const parsed = new URL(url.startsWith("http") ? url : `https://${url}`);
    return (
      parsed.hostname.replace(/^www\./, "").replace(/^m\./, "") === "youtube.com" &&
      parsed.pathname === "/feeds/videos.xml" &&
      /^UC[0-9A-Za-z_-]{22}$/.test(parsed.searchParams.get("channel_id") ?? "")
    );
  } catch {
    return false;
  }
}
