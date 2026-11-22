/** Small outline icons used by Spot the Original (stroke = currentColor unless given). */
type P = { size?: number; color?: string };
const base = (size: number) => ({ width: size, height: size, viewBox: "0 0 24 24", fill: "none", "aria-hidden": true as const, focusable: "false" as const });

export const BoltIcon = ({ size = 20, color = "currentColor" }: P) => (
  <svg {...base(size)}><path d="M13 2.5L4.5 13.5H12l-1 8 8.5-11H12l1-8z" stroke={color} strokeWidth="1.4" strokeLinejoin="round" /></svg>
);
export const TrophyIcon = ({ size = 20, color = "currentColor" }: P) => (
  <svg {...base(size)}><path d="M7 4h10v5a5 5 0 01-10 0V4zM7 6H4.5v1.5A3.5 3.5 0 008 11M17 6h2.5v1.5A3.5 3.5 0 0116 11M12 14v4M8.5 20.5h7M9.5 18h5" stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
export const FlameIcon = ({ size = 20, color = "currentColor" }: P) => (
  <svg {...base(size)}><path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.4 2.6-5.2 3.9-8.3.4 1.9 1.3 3 2.4 3.6.3-2.6 1.5-5 3.6-6.6-.3 2.8.9 4.5 2.1 6.2 1 1.4 1.5 2.9 1.5 4.6 0 4-2.9 6.7-7 6.7z" stroke={color} strokeWidth="1.4" strokeLinejoin="round" /><path d="M12 21c-1.7 0-2.9-1.2-2.9-2.9 0-1.8 1.6-2.7 2.3-4.4.9 1.3 3.5 2.4 3.5 4.6 0 1.6-1.2 2.7-2.9 2.7z" stroke={color} strokeWidth="1.4" strokeLinejoin="round" /></svg>
);
export const MusicIcon = ({ size = 24, color = "currentColor", muted = false }: P & { muted?: boolean }) => (
  <svg {...base(size)}>
    <path d="M9 18V6.5l11-2.5v11.5" stroke={color} strokeWidth="1.4" strokeLinejoin="round" />
    <circle cx="6.5" cy="18" r="2.5" stroke={color} strokeWidth="1.4" /><circle cx="17.5" cy="15.5" r="2.5" stroke={color} strokeWidth="1.4" />
    <path d="M9 10l11-2.5" stroke={color} strokeWidth="1.4" />
    {muted && <path d="M3.5 3.5l17 17" stroke={color} strokeWidth="1.6" strokeLinecap="round" />}
  </svg>
);
export const ArrowRight = ({ size = 20, color = "currentColor" }: P) => (
  <svg {...base(size)}><path d="M4 12h15m-5.5-6l6 6-6 6" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
export const ChevronRight = ({ size = 14, color = "currentColor" }: P) => (
  <svg {...base(size)}><path d="M9 5l7 7-7 7" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
export const TickIcon = ({ size = 14, color = "currentColor" }: P) => (
  <svg {...base(size)}><path d="M4.5 12.5l4.5 4.5 10.5-11" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
export const CloseIcon = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size)}><path d="M6 6l12 12M18 6L6 18" stroke={color} strokeWidth="1.5" strokeLinecap="round" /></svg>
);
