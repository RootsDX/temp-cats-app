/** Counts whole numbers up from zero when a screen opens. Respects reduced motion. */
export function countUp(root: ParentNode = document) {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  root.querySelectorAll<HTMLElement>(".page .seglist b, .page .attn b, .page .ring-c b, .page .stat b, .page .tile b").forEach((el) => {
    const t = el.firstChild; if (!t || t.nodeType !== 3) return;
    const txt = (t.nodeValue ?? "").trim(); if (!/^\d{1,7}$/.test(txt)) return;
    const to = Number(txt); if (to < 2) return;
    const t0 = performance.now(), dur = Math.min(1100, 400 + to * 4);
    const step = (now: number) => { const p = Math.min(1, (now - t0) / dur); const e = 1 - Math.pow(1 - p, 4); t.nodeValue = String(Math.round(to * e)); if (p < 1) requestAnimationFrame(step); };
    t.nodeValue = "0"; requestAnimationFrame(step);
  });
}
