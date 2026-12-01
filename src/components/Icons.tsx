/**
 * Small UI icons used across the flow that were not exportable before the Figma
 * MCP limit was reached. Drawn in the same thin-line (1.5px) style as the exported
 * iconify icons; replace with exact exports in the fidelity pass (docs/figma-fidelity.md).
 */
type P = { size?: number; color?: string; className?: string };
const s = (size = 24) => ({ width: size, height: size, viewBox: "0 0 24 24", fill: "none", "aria-hidden": true as const });

export const CheckIcon = ({ size = 16, color = "currentColor", className }: P) => (
  <svg {...s(size)} className={className}><path d="M4.5 12.5l5 5L19.5 7" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
export const CrossIcon = ({ size = 16, color = "currentColor", className }: P) => (
  <svg {...s(size)} className={className}><path d="M6 6l12 12M18 6L6 18" stroke={color} strokeWidth="1.5" strokeLinecap="round" /></svg>
);
export const MenuIcon = ({ size = 24, color = "#6e6a6a" }: P) => (
  <svg {...s(size)}><path d="M3 6h18M3 12h18M3 18h18" stroke={color} strokeWidth="1.2" strokeLinecap="round" /></svg>
);
export const BackIcon = ({ size = 20, color = "#000" }: P) => (
  <svg {...s(size)}><path d="M20 12H4m6-6l-6 6 6 6" stroke={color} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
export const GalleryIcon = ({ size = 22, color = "#000" }: P) => (
  <svg {...s(size)}><rect x="3.5" y="4.5" width="17" height="15" rx="2" stroke={color} strokeWidth="1.3" /><circle cx="9" cy="10" r="1.6" stroke={color} strokeWidth="1.3" /><path d="M4 17l5-4.5 3.5 3 3-2.5L20 17" stroke={color} strokeWidth="1.3" strokeLinejoin="round" /></svg>
);
export const ScanIcon = ({ size = 22, color = "#fff" }: P) => (
  <svg {...s(size)}><path d="M4 9V6a2 2 0 012-2h3M15 4h3a2 2 0 012 2v3M20 15v3a2 2 0 01-2 2h-3M9 20H6a2 2 0 01-2-2v-3M7 12h10" stroke={color} strokeWidth="1.4" strokeLinecap="round" /></svg>
);
export const FlashIcon = ({ size = 20, color = "#fff" }: P) => (
  <svg {...s(size)}><path d="M13 3L6 13.5h5L10 21l7-10.5h-5L13 3z" fill={color} /></svg>
);
export const TrashIcon = ({ size = 16, color = "#d33e3f" }: P) => (
  <svg {...s(size)}><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
export const BoxIcon = ({ size = 18, color = "#8c8c8c" }: P) => (
  <svg {...s(size)}><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM4 7.5l8 4.5 8-4.5M12 12v9" stroke={color} strokeWidth="1.2" strokeLinejoin="round" /></svg>
);
export const ThumbUpIcon = ({ size = 22, color = "#20744a" }: P) => (
  <svg {...s(size)}><path d="M7 10v10H4V10h3zm0 0l4-7c1.5 0 2.5 1 2.2 2.6L12.6 9H19a2 2 0 012 2.3l-1.2 7A2 2 0 0117.8 20H7" stroke={color} strokeWidth="1.3" strokeLinejoin="round" /></svg>
);
export const ThumbDownIcon = ({ size = 22, color = "#d54040" }: P) => (
  <svg {...s(size)}><path d="M7 14V4H4v10h3zm0 0l4 7c1.5 0 2.5-1 2.2-2.6L12.6 15H19a2 2 0 002-2.3l-1.2-7A2 2 0 0017.8 4H7" stroke={color} strokeWidth="1.3" strokeLinejoin="round" /></svg>
);
export const InfoIcon = ({ size = 20, color = "#6d28d9" }: P) => (
  <svg {...s(size)}><circle cx="12" cy="12" r="9" stroke={color} strokeWidth="1.3" /><path d="M12 11v6M12 7.5v.5" stroke={color} strokeWidth="1.5" strokeLinecap="round" /></svg>
);
export const BigCheckIcon = ({ size = 40, color = "#6d28d9" }: P) => (
  <svg {...s(size)}><path d="M3.5 12.5l5.5 5.5L20.5 6.5" stroke={color} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
export const AlertIcon = ({ size = 24, color = "currentColor" }: P) => (
  <svg {...s(size)}><path d="M12 7.5v6" stroke={color} strokeWidth="1.5" strokeLinecap="round" /><circle cx="12" cy="16.75" r="1" fill={color} /></svg>
);
export const QuestionIcon = ({ size = 24, color = "currentColor" }: P) => (
  <svg {...s(size)}><path d="M9.25 9.25a2.75 2.75 0 1 1 3.9 2.5c-.7.33-1.15.95-1.15 1.72v.53" stroke={color} strokeWidth="1.5" strokeLinecap="round" /><circle cx="12" cy="17" r="1" fill={color} /></svg>
);
export const FlagIcon = ({ size = 20, color = "currentColor" }: P) => (
  <svg {...s(size)}><path d="M5.5 21V4.5m0 0h10.25l-1.75 4 1.75 4H5.5" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
/** Search with no result (neutral "not found in the verified database" — never a warning or a counterfeit sign). */
export const SearchOffIcon = ({ size = 36, color = "#8c8c8c" }: P) => (
  <svg {...s(size)}><circle cx="10.5" cy="10.5" r="6.5" stroke={color} strokeWidth="1.3" /><path d="M15.25 15.25L20 20M8 10.5h5" stroke={color} strokeWidth="1.3" strokeLinecap="round" /></svg>
);
