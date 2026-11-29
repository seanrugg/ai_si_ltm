// One canvas lifecycle for the activity views (#504, reused by #505):
// devicePixelRatio, resize (ResizeObserver), pause when the tab is hidden
// (visibilitychange) or the canvas is offscreen (IntersectionObserver), and
// reduced motion (one static frame, no animation loop).
//
//   const { ref, animating } = useCanvasLoop(draw, { animate, deps });
//   <canvas ref={ref} aria-hidden="true" />
//
// draw(ctx, { width, height, t, animating }) paints one frame in CSS pixels;
// t is milliseconds since the loop started (0 for a static frame). The latest
// draw is always used. With animation off, the frame is redrawn when the size
// or any of `deps` changes.
import { useCallback, useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "./light.js";

const MAX_DPR = 2;

/** Backing-store size for a CSS box: whole pixels, devicePixelRatio capped at 2. */
export function backingSize(cssWidth, cssHeight, dpr = 1) {
  const ratio = Math.min(MAX_DPR, Math.max(1, Number(dpr) || 1));
  return { width: Math.round(cssWidth * ratio), height: Math.round(cssHeight * ratio), ratio };
}

/** True while the system asks for reduced motion; follows changes. */
export function useReducedMotion() {
  const [reduced, setReduced] = useState(() => prefersReducedMotion());
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!mql) return undefined;
    const handler = () => setReduced(Boolean(mql.matches));
    mql.addEventListener?.("change", handler);
    return () => mql.removeEventListener?.("change", handler);
  }, []);
  return reduced;
}

export function useCanvasLoop(draw, { animate = true, deps = [] } = {}) {
  const ref = useRef(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const reduced = useReducedMotion();
  const animating = animate && !reduced;
  const paintRef = useRef(() => {});

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !ctx) return undefined; // jsdom, or no 2D context
    let width = 0;
    let height = 0;
    let raf = 0;
    let start = 0;
    let visible = typeof document === "undefined" || document.visibilityState !== "hidden";
    let onscreen = true;

    const paint = (t) => {
      if (!width || !height) return;
      drawRef.current(ctx, { width, height, t, animating });
    };
    paintRef.current = () => paint(0);

    const frame = (now) => {
      raf = 0;
      if (!start) start = now;
      paint(now - start);
      schedule();
    };
    function schedule() {
      if (animating && visible && onscreen && !raf && typeof requestAnimationFrame === "function") {
        raf = requestAnimationFrame(frame);
      }
    }
    function stop() {
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      raf = 0;
    }

    const resize = (first = false) => {
      const rect = canvas.getBoundingClientRect();
      const { width: bw, height: bh, ratio } = backingSize(rect.width, rect.height, window.devicePixelRatio);
      width = rect.width;
      height = rect.height;
      if (canvas.width !== bw) canvas.width = bw;
      if (canvas.height !== bh) canvas.height = bh;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (!animating && first !== true) paint(0);
    };
    resize(true); // the static first frame is painted by the effect below

    let ro = null;
    if (typeof ResizeObserver === "function") {
      ro = new ResizeObserver(resize);
      ro.observe(canvas);
    } else {
      window.addEventListener("resize", resize);
    }

    let io = null;
    if (typeof IntersectionObserver === "function") {
      io = new IntersectionObserver((entries) => {
        onscreen = entries.some((e) => e.isIntersecting);
        if (onscreen) schedule();
        else stop();
      });
      io.observe(canvas);
    }

    const onVisibility = () => {
      visible = document.visibilityState !== "hidden";
      if (visible) schedule();
      else stop();
    };
    document.addEventListener("visibilitychange", onVisibility);

    if (animating) schedule();

    return () => {
      stop();
      ro?.disconnect();
      if (!ro) window.removeEventListener("resize", resize);
      io?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      paintRef.current = () => {};
    };
  }, [animating]);

  // Static frames follow the data.
  useEffect(() => {
    if (!animating) paintRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animating, ...deps]);

  const redraw = useCallback(() => paintRef.current(), []);
  return { ref, animating, redraw };
}
