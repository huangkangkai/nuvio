import type { CSSProperties, ReactNode } from "react";
import { CAT_COLOR, type Category } from "./types";

const STROKE_ICONS: Record<string, ReactNode> = {
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <line x1="16.6" y1="16.6" x2="21" y2="21" />
    </>
  ),
  back: (
    <>
      <line x1="20" y1="12" x2="4" y2="12" />
      <polyline points="10 6 4 12 10 18" />
    </>
  ),
  "chevron-right": <polyline points="9 6 15 12 9 18" />,
  "chevron-left": <polyline points="15 6 9 12 15 18" />,
  "chevron-down": <polyline points="6 9 12 15 18 9" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 14" />
    </>
  ),
  folder: (
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
  ),
  cloud: <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" />,
  plus: (
    <>
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </>
  ),
  upload: (
    <>
      <path d="M12 16V4" />
      <polyline points="6 10 12 4 18 10" />
      <path d="M4 20h16" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v12" />
      <polyline points="6 10 12 16 18 10" />
      <path d="M4 20h16" />
    </>
  ),
  trash: (
    <>
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
    </>
  ),
  pencil: (
    <path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
  ),
  move: (
    <>
      <polyline points="15 14 20 9 15 4" />
      <path d="M4 20v-7a4 4 0 0 1 4-4h12" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>
  ),
  close: (
    <>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </>
  ),
  check: <polyline points="20 6 9 17 4 12" />,
  sort: (
    <>
      <line x1="4" y1="6" x2="20" y2="6" />
      <line x1="4" y1="12" x2="14" y2="12" />
      <line x1="4" y1="18" x2="9" y2="18" />
    </>
  ),
  refresh: (
    <>
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </>
  ),
  file: (
    <>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </>
  ),
  key: (
    <>
      <circle cx="7.5" cy="15.5" r="3.5" />
      <path d="M10 13L20 3" />
      <path d="M17 6l3 3" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
    </>
  ),
  link: (
    <>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </>
  ),
  eye: (
    <>
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  alert: (
    <>
      <circle cx="12" cy="12" r="9" />
      <line x1="12" y1="8" x2="12" y2="12.5" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </>
  ),
  "select-all": (
    <>
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <polyline points="8 12 11 15 16 9" />
    </>
  ),
  "arrow-up": (
    <>
      <line x1="12" y1="19" x2="12" y2="5" />
      <polyline points="5 12 12 5 19 12" />
    </>
  ),
  music: (
    <>
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <polyline points="21 15 16 10 5 21" />
    </>
  ),
  video: (
    <>
      <polygon points="23 7 16 12 23 17 23 7" />
      <rect x="1" y="5" width="15" height="14" rx="2" />
    </>
  ),
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  list: (
    <>
      <line x1="8" y1="6" x2="21" y2="6" />
      <line x1="8" y1="12" x2="21" y2="12" />
      <line x1="8" y1="18" x2="21" y2="18" />
      <circle cx="4" cy="6" r="1" fill="currentColor" stroke="none" />
      <circle cx="4" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="4" cy="18" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  share: (
    <>
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <line x1="12" y1="11" x2="12" y2="16" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <line x1="12" y1="2" x2="12" y2="4.5" />
      <line x1="12" y1="19.5" x2="12" y2="22" />
      <line x1="4.93" y1="4.93" x2="6.7" y2="6.7" />
      <line x1="17.3" y1="17.3" x2="19.07" y2="19.07" />
      <line x1="2" y1="12" x2="4.5" y2="12" />
      <line x1="19.5" y1="12" x2="22" y2="12" />
      <line x1="4.93" y1="19.07" x2="6.7" y2="17.3" />
      <line x1="17.3" y1="6.7" x2="19.07" y2="4.93" />
    </>
  ),
  moon: (
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
  ),
  "arrow-down": (
    <>
      <line x1="12" y1="5" x2="12" y2="19" />
      <polyline points="19 12 12 19 5 12" />
    </>
  ),
  shield: (
    <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
  ),
  phone: (
    <>
      <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
      <line x1="11" y1="18" x2="13" y2="18" />
    </>
  ),
  pin: (
    <>
      <path d="M12 17v5" />
      <path d="M9 4h6l1 6 3 2v2H5v-2l3-2 1-6z" />
    </>
  ),
  columns: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <line x1="12" y1="4" x2="12" y2="20" />
    </>
  ),
  sync: (
    <>
      <polyline points="17 2 21 6 17 10" />
      <path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <polyline points="7 22 3 18 7 14" />
      <path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </>
  ),
  archive: (
    <>
      <rect x="3" y="4" width="18" height="5" rx="1.5" />
      <path d="M5 9v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9" />
      <line x1="10" y1="13.5" x2="14" y2="13.5" />
    </>
  ),
  queue: (
    <>
      <line x1="4" y1="6" x2="14" y2="6" />
      <line x1="4" y1="12" x2="14" y2="12" />
      <line x1="4" y1="18" x2="10" y2="18" />
      <polyline points="16 14 19 17 22 14" />
      <line x1="19" y1="9" x2="19" y2="17" />
    </>
  ),
};

export function Icon({
  name,
  size = 24,
  strokeWidth = 2,
  className,
  style,
}: {
  name: string;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
}) {
  if (name === "more") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" className={className} style={style} fill="currentColor" aria-hidden>
        <circle cx="12" cy="5" r="1.9" />
        <circle cx="12" cy="12" r="1.9" />
        <circle cx="12" cy="19" r="1.9" />
      </svg>
    );
  }
  if (name === "wand") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" className={className} style={style} fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <line x1="4" y1="20" x2="14.5" y2="9.5" />
        <path d="M17 3l.9 2.1L20 6l-2.1.9L17 9l-.9-2.1L14 6l2.1-.9L17 3z" fill="currentColor" stroke="none" />
        <path d="M19.5 12l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z" fill="currentColor" stroke="none" />
        <path d="M8 3l.6 1.4L10 5l-1.4.6L8 7l-.6-1.4L6 5l1.4-.6z" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={className}
      style={style}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {STROKE_ICONS[name] ?? STROKE_ICONS.file}
    </svg>
  );
}

type GlyphCat = Category | "folder";

const TONAL_BG: Record<GlyphCat, { bg: string; fg: string }> = {
  folder: { bg: "var(--md-primary-container)", fg: "var(--md-on-primary-container)" },
  image: { bg: "rgb(26 115 232 / 14%)", fg: "#1A73E8" },
  video: { bg: "rgb(147 51 234 / 14%)", fg: "#7E57C2" },
  audio: { bg: "rgb(234 134 0 / 15%)", fg: "#E37400" },
  doc: { bg: "rgb(2 132 199 / 14%)", fg: "#0284C7" },
  app: { bg: "rgb(20 108 46 / 14%)", fg: "#188038" },
  archive: { bg: "rgb(141 110 99 / 16%)", fg: "#8D6E63" },
  other: { bg: "var(--md-surface-container-highest)", fg: "var(--md-on-surface-variant)" },
};

function glyph(cat: GlyphCat, fg: string): ReactNode {
  switch (cat) {
    case "folder":
      return (
        <path
          d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"
          fill={fg}
        />
      );
    case "image":
      return (
        <>
          <rect x="3" y="5" width="18" height="14" rx="2.5" fill="none" stroke={fg} strokeWidth="2" />
          <circle cx="8.8" cy="9.8" r="1.5" fill={fg} />
          <path d="M5.5 17l4-4.2 3 2.8 2.3-2.3 3.7 3.7" fill="none" stroke={fg} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case "video":
      return (
        <>
          <rect x="3" y="5" width="18" height="14" rx="2.5" fill="none" stroke={fg} strokeWidth="2" />
          <path d="M10 9l5.5 3-5.5 3z" fill={fg} />
        </>
      );
    case "audio":
      return (
        <>
          <path
            d="M9.5 17.5V6.5l9-1.8v10.2"
            fill="none"
            stroke={fg}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="7" cy="17.5" r="2.5" fill={fg} />
          <circle cx="16" cy="15.2" r="2.5" fill={fg} />
        </>
      );
    case "doc":
      return (
        <>
          <path d="M7 3h7l5 5v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="none" stroke={fg} strokeWidth="2" strokeLinejoin="round" />
          <path d="M8.5 12.5h7M8.5 16h5M14 3v5h5" stroke={fg} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </>
      );
    case "app":
      return (
        <>
          <path d="M7 11.2a5 5 0 0 1 10 0v5.3a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 16.5v-5.3z" fill="none" stroke={fg} strokeWidth="2" />
          <path d="M8.6 6.2l1.3 2.2M15.4 6.2l-1.3 2.2" stroke={fg} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="10" cy="12.6" r="1" fill={fg} />
          <circle cx="14" cy="12.6" r="1" fill={fg} />
        </>
      );
    case "archive":
      return (
        <>
          <rect x="4" y="4" width="16" height="16" rx="2.5" fill="none" stroke={fg} strokeWidth="2" />
          <path d="M12 4.5v2.2M12 8.7v2M12 12.7v2" stroke={fg} strokeWidth="2" strokeLinecap="round" />
          <rect x="10.6" y="15.4" width="2.8" height="3" rx="1" fill={fg} />
        </>
      );
    default:
      return (
        <>
          <path d="M7 3h7l5 5v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="none" stroke={fg} strokeWidth="2" strokeLinejoin="round" />
          <path d="M14 3v5h5" fill="none" stroke={fg} strokeWidth="1.8" strokeLinejoin="round" />
        </>
      );
  }
}

export function CatIcon({
  cat,
  size = 42,
  color,
  className,
}: {
  cat: GlyphCat;
  size?: number;
  color?: string;
  className?: string;
}) {
  const tone = TONAL_BG[cat] ?? TONAL_BG.other;
  const fg = color ?? (cat === "folder" ? tone.fg : CAT_COLOR[cat as Category] ?? tone.fg);
  const bg = color ? `${color}22` : tone.bg;
  return (
    <span
      className={`cat-block${className ? ` ${className}` : ""}`}
      style={{
        background: bg,
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
      }}
    >
      <svg width={Math.round(size * 0.56)} height={Math.round(size * 0.56)} viewBox="0 0 24 24" aria-hidden>
        {glyph(cat, fg)}
      </svg>
    </span>
  );
}

const CONN_PALETTE = ["#0B57D0", "#00639B", "#146C2E", "#B06000", "#B3261E", "#006A6A"];

export function connColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return CONN_PALETTE[h % CONN_PALETTE.length];
}
