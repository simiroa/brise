import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PhoneConnectCard } from "./PhoneConnectCard";

const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callMock(...a),
  emitNotice: vi.fn(),
}));
const openMock = vi.fn();
vi.mock("../../lib/urls", () => ({ openExternalUrl: (...a: unknown[]) => openMock(...a) }));

const SHA = "0123456789abcdef0123456789abcdef";
const info = {
  available: true,
  version_code: 3,
  version_name: "0.3-test",
  sha256: SHA,
  size_bytes: 3_000_000,
  install_url: "http://100.90.12.3:7332/api/v1/shell/brise.apk?token=tok",
};
const status = {
  enabled: true,
  running: true,
  bound_addr: "100.90.12.3:7332",
  port: 7332,
  token: "tok",
  url: "http://100.90.12.3:7332/app?token=tok",
  qr_svg: '<svg data-testid="connect-qr"><rect/></svg>',
  bind_stale: false,
};

const renderCard = (s = status) => render(<PhoneConnectCard status={s}><div data-testid="adv-child">server rows</div></PhoneConnectCard>);

describe("PhoneConnectCard", () => {
  beforeEach(() => callMock.mockReset());

  it("APK 가 있으면 버전·두 단계·QR 하나·두 접이식(기본 닫힘)을 보인다", async () => {
    callMock.mockResolvedValue(info);
    renderCard();
    const card = await screen.findByTestId("phone-install-card");
    await waitFor(() => expect(card.textContent).toContain("0.3-test"));
    const steps = screen.getByTestId("phone-install-steps");
    expect(steps.tagName).toBe("OL");
    expect(steps.querySelectorAll("li")).toHaveLength(2);
    expect(steps.textContent).toMatch(/Tailscale/);
    expect(screen.getByTestId("phone-install-step2").textContent).toMatch(/Install app/);
    expect(card.querySelectorAll("svg[data-testid='connect-qr']")).toHaveLength(1);
    expect((screen.getByTestId("phone-install-trouble") as HTMLDetailsElement).open).toBe(false);
    expect((screen.getByTestId("phone-install-advanced") as HTMLDetailsElement).open).toBe(false);
    const t = screen.getByTestId("phone-install-trouble");
    expect(t.querySelectorAll("li")).toHaveLength(5);
    expect(t.textContent).toMatch(/may warn/);
    expect(t.textContent).toMatch(/Play Protect/);
  });

  it("고급 안에 서버 행·sha 앞 12자·설치 파일 주소가 있다", async () => {
    callMock.mockResolvedValue(info);
    renderCard();
    const adv = await screen.findByTestId("phone-install-advanced");
    await screen.findByTestId("phone-install-sha");
    expect(adv.contains(screen.getByTestId("adv-child"))).toBe(true);
    const sha = screen.getByTestId("phone-install-sha");
    expect(adv.contains(sha)).toBe(true);
    expect(sha.textContent).toContain(SHA.slice(0, 12));
    expect(sha.textContent).not.toContain(SHA.slice(0, 13));
    expect(sha.getAttribute("title")).toBe(SHA);
    expect(adv.contains(screen.getByTestId("phone-install-url"))).toBe(true);
    expect(screen.getByTestId("phone-install-url").textContent).toBe(info.install_url);
  });

  it("APK 가 없으면(dev 빌드) 설치 안내·접이식·버전·sha 를 빼고 브라우저로 열기만 안내한다", async () => {
    callMock.mockResolvedValue({ ...info, available: false, install_url: null });
    renderCard();
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("shell_install_info"));
    const step2 = await screen.findByTestId("phone-install-step2");
    expect(step2.textContent).toMatch(/Open in browser/);
    expect(step2.textContent).not.toMatch(/Install app/);
    expect(screen.queryByTestId("phone-install-trouble")).toBeNull();
    expect(screen.queryByTestId("phone-install-sha")).toBeNull();
    expect(screen.queryByTestId("phone-install-url")).toBeNull();
    expect(screen.getByTestId("phone-install-qr")).toBeTruthy(); // QR 은 그대로
  });

  it("조회가 실패해도 던지지 않고 APK 없음처럼 그린다", async () => {
    callMock.mockRejectedValueOnce(new Error("boom"));
    renderCard();
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("shell_install_info"));
    expect((await screen.findByTestId("phone-install-step2")).textContent).toMatch(/Open in browser/);
  });

  it("loopback(Tailscale 꺼짐)이면 QR 을 숨기고 Tailscale 을 켜라는 안내", async () => {
    callMock.mockResolvedValue({ ...info, install_url: null });
    renderCard({ ...status, bound_addr: "127.0.0.1:7332" });
    const box = await screen.findByTestId("phone-install-loopback");
    expect(box.textContent).toMatch(/Tailscale is off/);
    expect(screen.queryByTestId("phone-install-qr")).toBeNull();
    expect(screen.getByTestId("phone-install-card").querySelector("svg[data-testid='connect-qr']")).toBeNull();
  });

  it("서버가 꺼져 있으면 QR 대신 켜라는 안내", async () => {
    callMock.mockResolvedValue(info);
    renderCard({ ...status, running: false, bound_addr: undefined, url: undefined, qr_svg: undefined } as never);
    const card = await screen.findByTestId("phone-install-card");
    expect(card.textContent).toMatch(/Turn on the sync server/);
    expect(screen.queryByTestId("phone-install-qr")).toBeNull();
  });

  it("Tailscale 받기 링크는 외부 URL 을 연다", async () => {
    callMock.mockResolvedValue(info);
    renderCard();
    (await screen.findByTestId("phone-install-tailscale-link")).click();
    expect(openMock).toHaveBeenCalledWith("https://tailscale.com/download");
  });
});
