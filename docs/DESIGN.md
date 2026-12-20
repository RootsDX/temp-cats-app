# CATS interface design notes

**Idea:** a control room, not a spreadsheet. The screen answers "what needs me today?" first, then lets people dig in.

- **Themes:** dark first (night shifts, tablets in the plant) and a full light theme. The first visit follows the system setting; the sun/moon button in the top bar switches and remembers the choice. Tokens live at the top of `client/src/styles.css`.
- **Colour:** one accent (deep-sea cyan). Brand amber is kept for the mark and the offline warning. Green, amber, orange and red are reserved for status and always come with a word.
- **Type:** Bricolage Grotesque for headings and big figures, Figtree for everything else. Both are bundled (no external fonts), so the offline app looks the same.
- **Shell:** left menu with a sliding highlight, collapsible to icons (and a slide-in drawer on phones); glass top bar with quick jump (Ctrl or Cmd + K) for screens and assets, online/offline state, theme switch and account menu.
- **One showpiece:** the compliance ring on the dashboard, drawn once on load with a count-up. Other motion answers an action (menus, toasts, button press, tab change, bar growth) and is switched off for people who prefer reduced motion.
- **Shapes:** pill buttons, 12 px fields, 20 px cards, 28 px hero panels.
- **Accessibility:** visible focus ring, text contrast checked in both themes, keyboard-operable quick jump and menus, status never shown by colour alone.
