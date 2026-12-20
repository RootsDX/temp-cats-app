/** 60 theme colours to pick from. Any other colour can be entered as a hex code. */
export const SWATCHES: [string, string][] = [
  ["Crimson", "#C8102E"], ["Red", "#E53935"], ["Brick", "#B5442E"], ["Rust", "#C2571A"], ["Burnt orange", "#E65100"], ["Orange", "#F57C00"],
  ["Amber", "#FFA000"], ["Gold", "#C99700"], ["Mustard", "#B8860B"], ["Lemon", "#D4C200"], ["Lime", "#7CB518"], ["Leaf green", "#43A047"],
  ["Emerald", "#00875A"], ["Forest", "#1B5E20"], ["Pine", "#0B4F3C"], ["Jade", "#00A86B"], ["Mint", "#2BB59A"], ["Teal", "#00897B"],
  ["Deep teal", "#00695C"], ["Turquoise", "#00A6A6"], ["Cyan", "#00ACC1"], ["Sea cyan", "#0B6E94"], ["Sky", "#039BE5"], ["Azure", "#1E88E5"],
  ["Blue", "#1A73E8"], ["Cobalt", "#0047AB"], ["Royal blue", "#2F55D4"], ["Navy", "#1A2B5F"], ["Midnight", "#14213D"], ["Indigo", "#3949AB"],
  ["Iris", "#5C6BC0"], ["Violet", "#6D28D9"], ["Purple", "#7C3AED"], ["Grape", "#6A1B9A"], ["Plum", "#8E24AA"], ["Orchid", "#B455B6"],
  ["Magenta", "#C2185B"], ["Fuchsia", "#D81B60"], ["Rose", "#E91E63"], ["Pink", "#EC407A"], ["Coral", "#F4511E"], ["Salmon", "#E57368"],
  ["Burgundy", "#800020"], ["Maroon", "#7B1E3A"], ["Wine", "#6B1D3C"], ["Chocolate", "#6D4C41"], ["Coffee", "#795548"], ["Sand", "#A98467"],
  ["Olive", "#6B8E23"], ["Moss", "#556B2F"], ["Sage", "#6B8F71"], ["Slate", "#546E7A"], ["Steel", "#5C7A99"], ["Storm", "#455A64"],
  ["Graphite", "#37474F"], ["Charcoal", "#2B2F36"], ["Silver", "#78909C"], ["Stone", "#8D8A82"], ["Ocean", "#006994"], ["Sunset", "#F26B38"],
];

const hex2rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgb2hex = (c: number[]) => "#" + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
const lum = (c: number[]) => { const f = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
const contrast = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);
export const isHex = (s: string) => /^#[0-9a-fA-F]{6}$/.test(s);

let current: string | null = null;
/** Applies a client's theme colour to the whole interface. The colour is nudged lighter or darker only as much as needed to stay readable on the current dark or light background. */
export function applyThemeColour(hex: string | null) {
  current = hex && isHex(hex) ? hex : null; const root = document.documentElement.style;
  const names = ["--accent", "--accent-ink", "--accent-soft", "--accent-line"];
  if (!current) { names.forEach((n) => root.removeProperty(n)); return; }
  const dark = document.documentElement.dataset.theme !== "light"; const bg = dark ? [11, 17, 24] : [243, 245, 248];
  let c = hex2rgb(current); const toward = dark ? [255, 255, 255] : [0, 0, 0];
  for (let t = 0; contrast(c, bg) < 4.5 && t < 1; t += 0.05) c = mix(hex2rgb(current), toward, t);
  const ink = contrast(c, [255, 255, 255]) >= contrast(c, [4, 20, 28]) ? "#ffffff" : "#04141c";
  root.setProperty("--accent", rgb2hex(c)); root.setProperty("--accent-ink", ink);
  root.setProperty("--accent-soft", `rgba(${c.map(Math.round).join(",")},${dark ? 0.14 : 0.1})`); root.setProperty("--accent-line", `rgba(${c.map(Math.round).join(",")},.45)`);
}
// Re-apply when the person switches between dark and light.
if (typeof MutationObserver !== "undefined") new MutationObserver(() => applyThemeColour(current)).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
