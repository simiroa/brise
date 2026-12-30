/**
 * 프로시저럴 구름의 캔버스(셰이더는 cloudShader.ts) — 하늘 층(skyClouds Clouds)이 WebGL 을 쓸 수 있을 때 그린다. 못 쓰면 `onFail` 로 알리고
 * 호출자가 노이즈 판(SVG)으로 되돌린다.
 *
 * 비용: 낮은 해상도(가로·세로 절반, 픽셀 상한)로 초당 10번만 그린다. 문서가 숨었거나 히어로가 화면에 없거나(숨은 탭 = display:none)
 * 멈춤 표시(`frozen` — 사라지는 중인 층)면 그리지 않는다. 모션 줄이기면 바뀔 때만 한 장.
 * 시간은 모듈 하나가 갖는다 — 날씨가 바뀌어 하늘 층이 교차할 때 두 층이 같은 순간의 같은 구름을 다른 양으로 그려, 구름이 갈아 끼워지지 않고
 * 늘거나 주는 것으로 보인다.
 */
import { useEffect, useRef } from "react";
import { reportFallback } from "../lib/diag";
import { cloudLook, cloudSpan, FRAGMENT_SHADER, VERTEX_SHADER } from "./cloudShader";

const FRAME_MS = 100;
const SCALE = 0.5;
const MAX_PIXELS = 70_000;
/** 시간이 흐르는 빠르기(초당) — 가만히 두면 아주 천천히 자란다. */
const EVOLVE = 0.32;
/** 모양 번호 하나가 건너뛰는 시간 — 같은 노이즈를 따라가므로 이어서 변한다. */
const VARIANT_STEP = 24;
const VARIANT_WRAP = 160; // 시간 값이 커지면 셰이더 해시의 자릿수가 모자란다
/** 바람 → 옆으로 흐르는 빠르기(초당, 카드 높이 = 1). */
const WIND = { calm: 0.004, breeze: 0.009, strong: 0.02 } as const;

const epoch = Date.now();
const clock = () => (Date.now() - epoch) / 1000;

/** CSS 색(어떤 표기든) → 0..1 rgb. 브라우저에게 칠하게 하고 읽는다 — color-mix 결과는 oklab()/color() 로 나온다. */
function rgbOf(probe: CanvasRenderingContext2D, color: string): [number, number, number] {
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255];
}

export function canUseProceduralClouds(): boolean {
  return typeof WebGLRenderingContext !== "undefined" && typeof ResizeObserver !== "undefined";
}

export function ProceduralClouds({
  cloud,
  wind,
  variant,
  frozen = false,
  toneKey,
  onFail,
}: {
  cloud: number;
  wind: keyof typeof WIND;
  variant: number;
  frozen?: boolean;
  /** 바뀌면 구름 색을 다시 읽는다(시간대·날씨). */
  toneKey: string;
  onFail: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const target = (variant % VARIANT_WRAP) * VARIANT_STEP;
  // 그리기 루프가 읽는 최신 값 — 바뀔 때마다 GL 을 다시 만들지 않는다.
  const live = useRef({ cloud, wind, target, frozen, redraw: () => {} });
  live.current.cloud = cloud;
  live.current.wind = wind;
  live.current.target = target;
  live.current.frozen = frozen;
  const failRef = useRef(onFail);
  failRef.current = onFail;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const fail = (code: string) => {
      reportFallback("briefing", code, "procedural clouds off, noise plate used");
      failRef.current();
    };
    // 소프트웨어 렌더링이면 아예 받지 않는다(failIfMajorPerformanceCaveat) — CPU 로 돌리면 장식이 앱을 느리게 한다.
    const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, failIfMajorPerformanceCaveat: true, powerPreference: "low-power" });
    const probe = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
    if (!gl || !probe) return fail("cloud_webgl_unavailable");
    const program = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX_SHADER], [gl.FRAGMENT_SHADER, FRAGMENT_SHADER]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return fail("cloud_shader_failed");
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, "a");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    const u = (k: string) => gl.getUniformLocation(program, k);
    const loc = { R: u("R"), T: u("T"), W: u("W"), Z: u("Z"), P: u("P"), lit: u("uLit"), body: u("uBody"), shade: u("uShade") };

    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let shown = live.current.target; // 화면에 있는 모양 시간 — 목표로 서서히 따라간다
    let look = { ...cloudLook(live.current.cloud) };
    let visible = true;
    let lost = false;
    let last = 0;
    let span = 1;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const draw = (dt: number) => {
      const l = live.current;
      const snap = still.matches || dt <= 0;
      const k = snap ? 1 : 1 - Math.exp(-dt * 0.9); // ≈3초에 걸쳐 새 모양으로
      shown += (l.target - shown) * k;
      const want = cloudLook(l.cloud);
      look = {
        mix: look.mix + (want.mix - look.mix) * k,
        threshold: look.threshold + (want.threshold - look.threshold) * k,
        soft: look.soft + (want.soft - look.soft) * k,
        opacity: look.opacity + (want.opacity - look.opacity) * k,
      };
      const t = clock();
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(loc.R, canvas.width, canvas.height);
      gl.uniform1f(loc.Z, span);
      gl.uniform1f(loc.T, 31 + shown + (still.matches ? 0 : t * EVOLVE));
      gl.uniform1f(loc.W, still.matches ? 0 : t * WIND[l.wind]);
      gl.uniform4f(loc.P, look.mix, look.threshold, look.soft, look.opacity);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const running = () => !lost && visible && !document.hidden && !live.current.frozen;
    const tick = () => {
      timer = null;
      if (!running()) return;
      const now = performance.now();
      draw(last === 0 ? 0 : Math.min(0.3, (now - last) / 1000));
      last = now;
      if (!still.matches) timer = setTimeout(tick, FRAME_MS);
    };
    const kick = () => {
      if (timer === null) tick();
    };
    const readColors = () => {
      const css = getComputedStyle(canvas);
      for (const [name, where] of [["--cl-lit", loc.lit], ["--cl-body", loc.body], ["--cl-shade", loc.shade]] as const) {
        // 사용자 지정 속성은 color-mix 글자 그대로 돌아온다 — 캔버스의 color 로 풀어서 읽는다.
        canvas.style.color = `var(${name})`;
        gl.uniform3fv(where, rgbOf(probe, css.color));
      }
      canvas.style.color = "";
    };
    // 캔버스가 아니라 담는 칸을 잰다 — 캔버스를 재면 픽셀 수를 바꾸는 일이 다시 크기 변화로 돌아올 수 있다(CSS 가 늦게 붙은 순간의 ResizeObserver 고리).
    const box = canvas.parentElement ?? canvas;
    const resize = () => {
      const r = box.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      span = cloudSpan(r.height);
      const s = Math.min(SCALE, Math.sqrt(MAX_PIXELS / (r.width * r.height)));
      canvas.width = Math.max(2, Math.round(r.width * s));
      canvas.height = Math.max(2, Math.round(r.height * s));
      if (running()) draw(0.0001); // 크기가 바뀌면 캔버스가 지워진다 — 바로 다시 그린다
    };
    live.current.redraw = () => {
      readColors();
      kick();
      if (still.matches && running()) draw(0);
    };

    readColors();
    const ro = new ResizeObserver(resize);
    ro.observe(box);
    const io = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) kick();
    });
    io?.observe(canvas);
    const onVisibility = () => kick();
    document.addEventListener("visibilitychange", onVisibility);
    const onLost = (e: Event) => {
      e.preventDefault();
      lost = true;
      fail("cloud_webgl_lost");
    };
    canvas.addEventListener("webglcontextlost", onLost);
    still.addEventListener?.("change", kick);
    resize();
    kick();
    return () => {
      if (timer !== null) clearTimeout(timer);
      ro.disconnect();
      io?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("webglcontextlost", onLost);
      still.removeEventListener?.("change", kick);
      live.current.redraw = () => {};
    };
  }, []);

  useEffect(() => {
    live.current.redraw();
  }, [cloud, wind, target, frozen, toneKey]);

  return <canvas ref={canvasRef} className="brf-cloud-canvas" aria-hidden data-testid="brf-cloud-canvas" />;
}
