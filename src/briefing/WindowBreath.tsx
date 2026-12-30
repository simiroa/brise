/**
 * 창 입김 층(지시서 H) — 계산은 fogGrid.ts, 누름 규칙은 breathPress.ts(HeroFrame 이 포인터를 나눠 이 층의 핸들을 부른다).
 * 이 파일이 가진 것: 김 캔버스(2D, 폭 NW 칸) · 흐림 층(`backdrop-filter` + 김과 같은 가면) · 그리기 반복(rAF) · 크기 관찰.
 *
 * 수명: 그리기 반복은 김이 있을 때만 돈다 — 다 마르면 멈추고(캔버스를 비운다), 탭이 가려지면(paused) 멈추며, 언마운트 때 끊긴다.
 * 흐림 가면은 1/4 크기 그림을 초당 25번까지만, **해독이 끝난 뒤** 바꾼다(바로 바꾸면 깜빡인다). 김이 없으면 흐림 층은 숨긴다.
 * 레이어: .brf-sky 위, .brf-hero-body(글자·그래프) 아래 — 글자는 늘 김 위에서 읽힌다. 포인터는 받지 않는다(HeroFrame 이 받는다).
 */
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { reportFallback } from "../lib/diag";
import { blowStep, createFog, DRY_EPS, DRY_MS, dryAndPaint, gridHeight, maskAlpha, newPuff, NW, resizeFog, rub, seeded, type Fog, type FogTone, type Puff } from "./fogGrid";

/** 김의 색 — 캔버스 픽셀 값이라 CSS 색 리터럴이 아니다. 밝은(낮) 하늘에서는 연한 청회가 하늘에 묻혀 안 보여 더 희고 짙게 쓴다. */
const TONE: Record<"dark" | "light", FogTone> = { dark: [216, 224, 232], light: [250, 252, 254, 1.75] };
const MASK_EVERY_MS = 40;
/** 입김은 불기 시작한 뒤 이만큼은 계속 자란다(짧게 눌러도 한 번은 제대로 서린다). */
const MIN_BLOW_MS = 620;

/** 좌표는 모두 화면(client) 좌표 — 층이 자기 자리를 재서 칸으로 바꾼다. */
export interface BreathHandle {
  /** 입김 시작(누르고 있는 동안 자란다). */
  hold(clientX: number, clientY: number): void;
  /** 놓음 — 시작 뒤 MIN_BLOW_MS 가 안 지났으면 그때까지 더 분다. */
  release(): void;
  /** 짧은 입김 하나(hold + release). */
  puff(clientX: number, clientY: number): void;
  /** 손가락으로 닦기 — 두 점 사이를 문지른다. 부는 중이면 놓는다. */
  rub(x0: number, y0: number, x1: number, y1: number): void;
  /** 김이 조금이라도 남아 있나. */
  hasFog(): boolean;
}

export const WindowBreath = forwardRef<BreathHandle, { paused: boolean; bright?: boolean; rnd?: () => number }>(function WindowBreath({ paused, bright = false, rnd = Math.random }, ref) {
  const layer = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const blur = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const toneRef = useRef(TONE.dark);
  toneRef.current = bright ? TONE.light : TONE.dark;
  const rndRef = useRef(rnd);
  rndRef.current = rnd;
  /** 그리기 반복이 읽는 가변 상태 — 렌더와 무관하다. */
  const s = useRef({
    fog: null as Fog | null,
    img: null as ImageData | null,
    gx: null as CanvasRenderingContext2D | null,
    mc: null as HTMLCanvasElement | null,
    mx: null as CanvasRenderingContext2D | null,
    mi: null as ImageData | null,
    puff: null as (Puff & { hold: boolean; at: number }) | null,
    raf: 0,
    last: 0,
    live: false,
    maskAt: 0,
    maskBusy: false,
    maskGen: 0,
    disposed: false,
    timers: new Set<ReturnType<typeof setTimeout>>(),
    kick: () => {},
    cell: (_x: number, _y: number): [number, number] | null => null,
  });

  useEffect(() => {
    const st = s.current;
    st.disposed = false;
    const cv = canvas.current;
    const box = layer.current;
    if (!cv || !box) return;
    const noiseRnd = seeded(7);

    /** 격자를 카드 크기에 맞춘다. 크기를 못 재면(숨김) false. */
    const ensure = (): boolean => {
      const w = box.clientWidth, h = box.clientHeight;
      if (!w || !h) return false;
      const nh = gridHeight(w, h);
      if (st.fog && st.fog.nh === nh) return true;
      const gx = st.gx ?? cv.getContext("2d");
      if (!gx) return false;
      st.gx = gx;
      st.fog = st.fog ? resizeFog(st.fog, nh, seeded(7)) : createFog(NW, nh, noiseRnd);
      cv.width = NW;
      cv.height = nh;
      st.img = gx.createImageData(NW, nh);
      const mc = st.mc ?? (st.mc = document.createElement("canvas"));
      mc.width = NW / 4;
      mc.height = Math.floor(nh / 4);
      st.mx = st.mx ?? mc.getContext("2d");
      st.mi = st.mx ? st.mx.createImageData(mc.width, mc.height) : null;
      return true;
    };

    const hideBlur = () => {
      st.maskGen += 1;
      blur.current?.removeAttribute("data-on");
    };
    const maskBlur = (now: number, force: boolean) => {
      const { fog, mc, mx, mi } = st;
      if (!fog || !mc || !mx || !mi) return;
      if (force && !maskAlpha(fog, mi.data, mc.width, mc.height)) return hideBlur();
      if (st.maskBusy || (!force && now - st.maskAt < MASK_EVERY_MS)) return;
      st.maskAt = now;
      if (!force && !maskAlpha(fog, mi.data, mc.width, mc.height)) return hideBlur();
      mx.putImageData(mi, 0, 0);
      const url = mc.toDataURL();
      const img = new Image();
      const gen = ++st.maskGen;
      st.maskBusy = true;
      img.src = url;
      // 해독이 끝난 뒤에 바꾼다 — 바로 바꾸면 가면이 비는 프레임이 생겨 깜빡인다.
      // 그 사이 김이 다 말라 hideBlur() 가 돌았으면(maskGen 불일치 또는 !live) 낡은 가면은 버린다.
      img.decode().then(
        () => {
          const el = blur.current;
          if (st.disposed || st.maskGen !== gen || !st.live || !el) return;
          el.style.maskImage = el.style.webkitMaskImage = `url(${url})`;
          el.setAttribute("data-on", "1");
        },
        () => reportFallback("briefing", "breath_mask_decode", "blur mask not swapped"),
      ).finally(() => (st.maskBusy = false));
    };

    function frame(now: number) {
      st.raf = 0;
      const { fog, img, gx } = st;
      if (st.disposed || pausedRef.current || !fog || !img || !gx) return;
      const dt = Math.max(0, Math.min(50, now - st.last));
      st.last = now;
      const b = st.puff;
      if (b) {
        blowStep(fog, b, dt);
        if (!b.hold) st.puff = null;
      }
      const max = dryAndPaint(fog, st.puff ? 0 : dt, DRY_MS, img.data, toneRef.current);
      gx.putImageData(img, 0, 0);
      const done = max <= DRY_EPS && !st.puff;
      if (done) {
        st.live = false;
        hideBlur();
        gx.clearRect(0, 0, NW, fog.nh);
        return;
      }
      maskBlur(now, false);
      st.raf = requestAnimationFrame(frame);
    }
    st.kick = () => {
      st.live = true;
      if (st.raf || st.disposed || pausedRef.current) return;
      st.last = performance.now();
      st.raf = requestAnimationFrame(frame);
    };
    st.cell = (cx, cy) => {
      if (!ensure() || !st.fog) return null;
      const r = box.getBoundingClientRect();
      if (!r.width) return null;
      const k = NW / r.width; // 칸은 정사각 — 세로도 폭 기준
      return [(cx - r.left) * k, (cy - r.top) * k];
    };
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => void ensure());
    ro?.observe(box);
    return () => {
      st.disposed = true;
      ro?.disconnect();
      if (st.raf) cancelAnimationFrame(st.raf);
      st.raf = 0;
      st.live = false;
      st.timers.forEach(clearTimeout);
      st.timers.clear();
      st.kick = () => {};
    };
  }, []);

  // 탭이 가려지면 멈추고, 돌아오면(김이 남았으면) 다시 돈다.
  useEffect(() => {
    const st = s.current;
    if (paused) {
      if (st.raf) cancelAnimationFrame(st.raf);
      st.raf = 0;
    } else if (st.live) st.kick();
  }, [paused]);

  useImperativeHandle(
    ref,
    () => {
      const hold = (cx: number, cy: number) => {
        const st = s.current;
        const p = st.cell(cx, cy);
        if (!p) return;
        st.puff = { ...newPuff(p[0], p[1], rndRef.current), hold: true, at: performance.now() };
        st.kick();
      };
      const release = () => {
        const st = s.current;
        const b = st.puff;
        if (!b) return;
        const timer = setTimeout(() => {
          st.timers.delete(timer);
          b.hold = false;
        }, Math.max(0, MIN_BLOW_MS - (performance.now() - b.at)));
        st.timers.add(timer);
      };
      return {
        hold,
        release,
        puff(cx, cy) {
          hold(cx, cy);
          release();
        },
        rub(x0, y0, x1, y1) {
          const st = s.current;
          const a = st.cell(x0, y0), b = st.cell(x1, y1);
          if (!a || !b || !st.fog) return;
          if (st.puff) st.puff.hold = false;
          rub(st.fog, a[0], a[1], b[0], b[1]);
          st.kick();
        },
        hasFog: () => s.current.live,
      };
    },
    [],
  );

  return (
    <div ref={layer} className="brf-breath" aria-hidden data-testid="brf-breath">
      <div ref={blur} className="brf-breath-blur" data-testid="brf-breath-blur" />
      <canvas ref={canvas} className="brf-breath-fog" />
    </div>
  );
});

