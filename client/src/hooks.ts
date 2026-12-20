import { useEffect, useRef, useState } from "react";
export const prefersReducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Counts a number up from zero once, easing out. Jumps straight to the value when the person prefers reduced motion. */
export function useCountUp(target: number, ms = 900, delay = 0) {
  const [v, setV] = useState(prefersReducedMotion() ? target : 0); const done = useRef(false);
  useEffect(() => {
    if (prefersReducedMotion()) { setV(target); return; }
    let raf = 0; let start = 0; const from = done.current ? v : 0; done.current = true;
    const t = setTimeout(() => { const step = (now: number) => { start ||= now; const p = Math.min(1, (now - start) / ms); setV(Math.round(from + (target - from) * (1 - Math.pow(1 - p, 4)))); if (p < 1) raf = requestAnimationFrame(step); }; raf = requestAnimationFrame(step); }, delay);
    return () => { clearTimeout(t); cancelAnimationFrame(raf); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  return v;
}
/** True one frame after mount, so CSS transitions have a starting state to move from. */
export function useMounted(delay = 30) { const [m, setM] = useState(prefersReducedMotion()); useEffect(() => { const t = setTimeout(() => setM(true), delay); return () => clearTimeout(t); }, [delay]); return m; }
