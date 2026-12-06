import type { ReactNode } from "react";

const icons = {
  plus: <path d="M8 3v10M3 8h10" />,
  grip: <path d="M5 4.5h6M5 8h6M5 11.5h6" />,
  close: <path d="m4 4 8 8M12 4l-8 8" />,
  edit: <path d="M3 13l.6-2.8 7.8-7.8 2.2 2.2-7.8 7.8L3 13zM9.8 4l2.2 2.2" />,
  note: <path d="M3 2.5h10v11H3zM5.5 5.5h5M5.5 8h5M5.5 10.5h3" />,
  trash: <path d="M3 4.5h10M6 4.5V2.5h4v2M4.5 4.5l.7 9h5.6l.7-9M6.5 7v4M9.5 7v4" />,
  archive: <path d="M2.5 4.5h11v2.5h-11zM3.5 7v6.5h9V7M6.5 9.5h3" />,
  restore: <path d="M3 6.5a5 5 0 1 1 .7 5.2M3 2.5v4h4" />,
  eye: (
    <>
      <path d="M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4S1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="1.8" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M2.5 5.2C1.9 5.9 1.5 6.7 1.5 8c0 0 2.4 4 6.5 4 1.1 0 2.1-.3 2.9-.8M6 4.2c.6-.1 1.3-.2 2-.2 4.1 0 6.5 4 6.5 4a11 11 0 0 1-2.1 2.4M2.5 2.5l11 11" />
    </>
  ),
  compare: <path d="M2 3.5h12M5.5 3.5v9M10.5 3.5v9M2 12.5h12" />,
  download: <path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10" />,
  lock: <path d="M3.5 6.5h9v7h-9zM5.5 6.5V4.8a2.5 2.5 0 0 1 5 0v1.7" />,
  arrowUp: <path d="M8 13V3M4 7l4-4 4 4" />,
  arrowDown: <path d="M8 3v10M4 9l4 4 4-4" />,
  arrowRight: <path d="M2.5 8h11M9 3.5 13.5 8 9 12.5" />,
  chevron: <path d="m6 3.5 4.5 4.5L6 12.5" />,
  skip: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="m4.2 11.8 7.6-7.6" />
    </>
  ),
  skipOff: <circle cx="8" cy="8" r="5.6" />,
  arrowLeft: <path d="M13.5 8h-11M7 3.5 2.5 8 7 12.5" />,
  check: <path d="m2.5 8.5 3.5 3 7.5-7.5" />,
  settings: (
    <>
      <circle cx="8" cy="8" r="2.4" />
      <path d="M8 2.2v1.4M8 12.4v1.4M2.2 8h1.4M12.4 8h1.4M3.9 3.9l1 1M11.1 11.1l1 1M12.1 3.9l-1 1M4.9 11.1l-1 1" />
    </>
  ),
  logout: <path d="M6 3H3v10h3M9.5 5.5 12 8l-2.5 2.5M5.5 8H12" />,
  pin: <path d="M5.5 2.5h5M6 2.5v3.6L4.2 8.5h7.6L10 6.1V2.5M8 8.5v5" />,
  undo: <path d="M3 6.5h6.5a3.5 3.5 0 0 1 0 7H7M5.5 4 3 6.5 5.5 9" />,
  redo: <path d="M13 6.5H6.5a3.5 3.5 0 0 0 0 7H9M10.5 4 13 6.5 10.5 9" />,
  axis: <path d="M4.5 2.5v11M4.5 4h3M4.5 8h4.5M4.5 12h3M11.5 4.5h2M11.5 8h2M11.5 11.5h2" />,
  table: <path d="M2.5 3.5h11v9h-11zM2.5 6.5h11M6.5 6.5v6M10.5 6.5v6" />,
  axisH: <path d="M2.5 11.5h11M4.5 11.5V9M8 11.5V5M11.5 11.5V7.5M3.5 5h2M7 2.5h2M10.5 5h2" />,
  zoomIn: (
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M5 7h4M7 5v4M10.3 10.3 13.5 13.5" />
    </>
  ),
  zoomOut: (
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M5 7h4M10.3 10.3 13.5 13.5" />
    </>
  ),
  focusCluster: (
    <>
      <circle cx="8" cy="8" r="5" />
      <circle cx="8" cy="8" r="1.6" />
    </>
  ),
  resetView: <path d="M2.5 6V2.5H6M10 2.5h3.5V6M2.5 10v3.5H6M10 13.5h3.5V10" />,
  expand: <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />,
  collapse: <path d="M3 6.5h3.5V3M13 9.5H9.5V13M6.5 6.5 2.5 2.5M9.5 9.5l4 4" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof icons;

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {icons[name]}
    </svg>
  );
}
