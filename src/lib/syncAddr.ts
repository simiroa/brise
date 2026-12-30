/**
 * 동기화 서버 바인드 주소가 loopback 인가 — sync_server::bind::pick_bind_addr 는 Tailscale 인터페이스가
 * 없으면 127.0.0.1 로 폴백한다(= 이 PC 에서만 접속 가능). 프런트가 대역을 다시 판정하지 않고
 * 백엔드가 고른 주소의 접두사만 본다. 설정 > 동기화·온보딩 연결 단계가 함께 쓴다.
 */
export function isLoopback(boundAddr: string | null | undefined): boolean {
  return !!boundAddr && boundAddr.startsWith("127.0.0.1:");
}
