/** 설정 QR 상자 — 연결 QR(SyncSection)과 폰 앱 설치 QR(PhoneInstallCard)이 같이 쓴다. 서버가 준 SVG 마크업을 그대로 넣는다. */
export function QrBox({ svg }: { svg: string }) {
  return (
    <div
      className="brise-qr-box"
      // PLAN-2026-09-12 §7 — 이 `#fff` 는 **테마가 아니라 데이터다.** 토큰으로 바꾸지
      // 않는다. QR 은 어두운 모듈/밝은 여백이 규격이고, 코드 둘레의 여백(quiet zone,
      // 여기 padding: 8)까지 밝아야 스캐너가 읽는다. 서버가 주는 SVG 는
      // qrcode::render::svg::Color 기본값(검정 모듈)이라(src-tauri/src/commands/sync.rs
      // build_qr_svg), 이 상자를 테마 표면색으로 칠하면 다크 테마에서 검정 위 검정이 되어
      // **스캔이 아예 안 된다.** 그래서 앱 테마와 무관하게 항상 흰 바탕이다 — 카드 자체의
      // flat/acrylic 시트 색과도 별개(SINGLE-SHEET 계약 예외 지점).
      style={{
        background: "#fff",
        border: "1px solid var(--divider)",
        borderRadius: "var(--radius-sm)",
        padding: 8,
        boxSizing: "border-box",
        flex: "none",
        width: 180,
        height: 180,
      }}
    >
      {/* 서버가 준 SVG는 qrcode::render의 min_dimensions 로 자기 자신의 width/height 속성을 갖고 있다 — 그대로 두면
          180px 박스에서 넘치거나 잘린다. 그 한 규칙만 스코프한 <style> 을 형제로 둔다. */}
      <style>{".brise-qr-box svg{width:100%;height:100%;display:block}"}</style>
      <div style={{ width: "100%", height: "100%" }} dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}
