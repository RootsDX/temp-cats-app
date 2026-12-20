import { useCallback, useEffect, useState } from "react";
export type Theme = "dark" | "light";
const META: Record<Theme, string> = { dark: "#0b1118", light: "#f3f5f8" };
const read = (): Theme => (document.documentElement.dataset.theme === "light" ? "light" : "dark");
/** Dark or light, remembered on this device. The first visit follows the system setting (set by a tiny script in index.html before paint). */
export function useTheme() {
  const [theme, setT] = useState<Theme>(read);
  const apply = useCallback((t: Theme) => {
    document.documentElement.dataset.theme = t; setT(t);
    try { localStorage.setItem("cats.theme", t); } catch { /* storage unavailable */ }
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", META[t]);
  }, []);
  useEffect(() => { document.querySelector('meta[name="theme-color"]')?.setAttribute("content", META[theme]); }, [theme]);
  return { theme, toggle: () => apply(theme === "dark" ? "light" : "dark") };
}
