// One hand-drawn icon set: 24px grid, 1.9 stroke, round joins. No emoji, no glyph fonts.
// Every icon is decoration next to a text label, so all of them are hidden from screen readers.
import type { ReactNode, SVGProps } from "react";

const Svg = ({ children, ...p }: SVGProps<SVGSVGElement> & { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
    {children}
  </svg>
);

export const Mic = () => <Svg><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" /></Svg>;
export const Lock = () => <Svg><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3M12 14.5v2.5" /></Svg>;
export const Check = () => <Svg><path d="M5 12.5l4.5 4.5L19 7.5" /></Svg>;
export const Cross = () => <Svg><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" /></Svg>;
export const Send = () => <Svg><path d="M4 12h14M12.5 6l6 6-6 6" /></Svg>;
export const Skip = () => <Svg><path d="M5 6l8 6-8 6zM18 6v12" /></Svg>;
export const Redo = () => <Svg><path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4.5v4h4" /></Svg>;
export const Eye = () => <Svg><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></Svg>;
/** Nutcracker's face: a rule caught it. */
export const Jaw = () => <Svg><rect x="5" y="3.5" width="14" height="8.5" rx="2" /><path d="M5 15.5h14v2.5a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 18zM9 12v3.5M12 12v3.5M15 12v3.5M9 7.5h.01M15 7.5h.01" /></Svg>;
/** Antlers: the scout (Grok) caught it. */
export const Antler = () => <Svg><path d="M12 21v-7M12 14c0-3-2.5-3.5-4.5-5.5M12 14c0-3 2.5-3.5 4.5-5.5M7.5 8.5V4M7.5 8.5H4M16.5 8.5V4M16.5 8.5H20" /><circle cx="12" cy="20" r="1.4" fill="currentColor" stroke="none" /></Svg>;
export const Key = () => <Svg><circle cx="8" cy="14.5" r="4" /><path d="M11 11.5L19.5 3M16 6.5l2.5 2.5M13.5 9l1.5 1.5" /></Svg>;
export const Card = () => <Svg><rect x="3" y="5.5" width="18" height="13" rx="2.5" /><path d="M3 10h18M7 14.5h4" /></Svg>;
export const Stars = () => <Svg><path d="M12 4v16M5 8l14 8M19 8L5 16" /></Svg>;
export const Person = () => <Svg><circle cx="12" cy="8" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></Svg>;
export const Scroll = () => <Svg><path d="M7 4h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 9h6M9 13h6M9 17h3" /></Svg>;

export function KindIcon({ kind }: { kind: string }) {
  if (kind === "card") return <Card />;
  if (kind === "password") return <Stars />;
  if (kind === "pii") return <Person />;
  return <Key />;
}
