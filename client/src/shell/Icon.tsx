const paths = {
  undo: <path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />,
  redo: <path d="m15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />,
  bold: <path d="M7 4h6a4 4 0 0 1 0 8H7zm0 8h7a4 4 0 0 1 0 8H7z" />,
  italic: <path d="M10 4h9M5 20h9M14 4 10 20" />,
  underline: <path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14" />,
  strike: <path d="M4 12h16M16.5 7.5C16 5.6 14.3 4.5 12 4.5c-2.8 0-4.5 1.5-4.5 3.5 0 1.4.8 2.4 2.5 3M7.5 16.5c.5 1.9 2.2 3 4.5 3 2.8 0 4.5-1.5 4.5-3.5 0-.7-.2-1.3-.5-1.8" />,
  code: <path d="m9 8-4 4 4 4M15 8l4 4-4 4" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  quote: <path d="M5 11h4v6H4v-5c0-3 1.5-5 4-6M15 11h4v6h-5v-5c0-3 1.5-5 4-6" />,
  bullets: <><path d="M9 6h12M9 12h12M9 18h12" /><path d="M4 6h.01M4 12h.01M4 18h.01" strokeWidth="3" /></>,
  numbered: <path d="M10 6h11M10 12h11M10 18h11M3 5l2-1v5M3 14c0-2 4-2 4 0 0 1-4 3-4 4h4" />,
  outdent: <path d="M11 6h10M11 12h10M11 18h10M7 8l-4 4 4 4" />,
  indent: <path d="M11 6h10M11 12h10M11 18h10M3 8l4 4-4 4" />,
  clear: <path d="M6 4h12M12 4 8 20M15 14l6 6M21 14l-6 6" />,
  equation: <path d="M5 5h9M9 3 5 21M3 17h10M16 10h6M19 7v6M16 18h6" />,
  sigma: <path d="M18 5H6l6 7-6 7h12" />,
  comment: <path d="M5 5h14v10H10l-4 4v-4H5z" />,
  grip: <path strokeWidth={3} d="M9 6h0M15 6h0M9 12h0M15 12h0M9 18h0M15 18h0" />,
  command: <path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z" />,
  superscript: <path d="m4 8 8 10M12 8 4 18M15 4h3.5a1.5 1.5 0 0 1 0 3L15 10h5" />,
  subscript: <path d="m4 6 8 10M12 6 4 16M15 15h3.5a1.5 1.5 0 0 1 0 3L15 21h5" />,
  footnote: <path d="M4 6h11M4 11h11M4 16h6M18 4v6M16 6l2-2" />,
  table: <><rect x="3" y="4" width="18" height="16" rx="1" /><path d="M3 10h18M9 4v16M15 10v10" /></>,
  rowAbove: <><rect x="3" y="11" width="18" height="9" rx="1" /><path d="M3 15.5h18M9 11v9M15 11v9M12 3v5M9.5 5.5h5" /></>,
  rowBelow: <><rect x="3" y="4" width="18" height="9" rx="1" /><path d="M3 8.5h18M9 4v9M15 4v9M12 16v5M9.5 18.5h5" /></>,
  columnLeft: <><rect x="11" y="3" width="9" height="18" rx="1" /><path d="M15.5 3v18M11 9h9M11 15h9M3 12h5M5.5 9.5v5" /></>,
  columnRight: <><rect x="4" y="3" width="9" height="18" rx="1" /><path d="M8.5 3v18M4 9h9M4 15h9M16 12h5M18.5 9.5v5" /></>,
  deleteRow: <><rect x="2" y="8" width="13" height="8" rx="1" /><path d="M6.3 8v8M10.6 8v8M17.5 9.5l4 4M21.5 9.5l-4 4" /></>,
  deleteColumn: <><rect x="8" y="2" width="8" height="13" rx="1" /><path d="M8 6.3h8M8 10.6h8M10 17.5l4 4M14 17.5l-4 4" /></>,
  mergeCells: <><rect x="3" y="5" width="18" height="14" rx="1" /><path d="M5.5 12h4M8 10l2 2-2 2M18.5 12h-4M16 10l-2 2 2 2" /></>,
  splitCell: <><rect x="3" y="5" width="18" height="14" rx="1" /><path d="M12 5v14M5.5 12h3.5M7 10.5 5.5 12 7 13.5M18.5 12H15M17 10.5l1.5 1.5-1.5 1.5" /></>,
  headerRow: <><path d="M3.5 4.5h17v5h-17z" fill="currentColor" fillOpacity={0.3} /><rect x="3" y="4" width="18" height="16" rx="1" /><path d="M3 10h18M9 10v10M15 10v10" /></>,
  headerColumn: <><path d="M3.5 4.5h5v15h-5z" fill="currentColor" fillOpacity={0.3} /><rect x="3" y="4" width="18" height="16" rx="1" /><path d="M9 4v16M9 9.5h12M9 15h12M15 4v16" /></>,
  gripHorizontal: <path strokeWidth={3} d="M6 9h0M12 9h0M18 9h0M6 15h0M12 15h0M18 15h0" />,
  figure: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8" cy="9" r="1.5" /><path d="m4 18 5-5 3 3 3-4 5 6" /></>,
  crossReference: <path d="M4 7h9M4 12h6M4 17h9M16 9l4 3-4 3M20 12h-6" />,
  references: <path d="M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h10M9 8h5" />,
  outline: <path d="M4 6h16M8 12h12M8 18h12M4 12h.01M4 18h.01" />,
  versions: <path d="M12 7v5l3 2M3.5 12a8.5 8.5 0 1 0 2.5-6M3 3v4h4" />,
  profile: <path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5" />,
  live: <><circle cx="9" cy="9" r="3" /><circle cx="17" cy="11" r="2.5" /><path d="M3 20c.5-3 3-5 6-5s5.5 2 6 5M14 19c.5-2 2-3.5 4-3.5s3 1 3.5 3" /></>,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  check: <path d="m5 12 5 5L20 7" />,
  minus: <path d="M5 12h14" />,
  plus: <path d="M12 5v14M5 12h14" />,
  paragraph: <path d="M13 4v16M17 4v16M19 4H9.5a4.5 4.5 0 0 0 0 9H13" />,
  heading: <path d="M6 4v16M18 4v16M6 12h12" />,
  omega: <path d="M4 20h5v-2.5A7 7 0 1 1 15 17.5V20h5" />,
  chevronUp: <path d="m6 15 6-6 6 6" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  chevronRight: <path d="m9 6 6 6-6 6" />,
  chevronLeft: <path d="m15 6-6 6 6 6" />,
  history: <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2" />,
  newChat: <path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M18.4 3.6a2 2 0 0 1 2.9 2.9L12 15.8 8 17l1.2-4z" />,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none" />,
  sparkle: <path d="M12 3c.6 4.2 2.8 6.4 7 7-4.2.6-6.4 2.8-7 7-.6-4.2-2.8-6.4-7-7 4.2-.6 6.4-2.8 7-7zM19 16c.2 1.4.9 2.1 2.3 2.3-1.4.2-2.1.9-2.3 2.3-.2-1.4-.9-2.1-2.3-2.3 1.4-.2 2.1-.9 2.3-2.3z" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth={3} />,
  "chevron-down": <path d="m6 9 6 6 6-6" />,
  mic: <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6" />,
  copy: <path d="M9 9h10v11H9zM5 15V4h10" />,
  search: <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />,
  selection: <path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 10h8M8 14h5" />,
  swap: <path d="M7 4 3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7" />,
  note: <path d="M5 4h14v10l-6 6H5zM19 14h-6v6M8.5 8.5h7M8.5 12h4" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  pencil: <path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" />,
  textColor: <path d="M7 15 12 4l5 11M8.8 11h6.4" />,
  highlight: <path d="m9 15 7.5-7.5a2 2 0 0 0-3-3L6 12l-1 4zM5 16l-1 2h4" />,
  fontSize: <path d="M3 7V5h10v2M8 5v14M6 19h4M14 12v-1h7v1M17.5 11v8M16 19h3" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
};

export type IconName = keyof typeof paths;

/** SciDoc's mark: a citation's brackets around the cursor. */
export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg className="app-logo" width={size} height={size} viewBox="0 0 32 32" fill="none" strokeWidth={3.4} aria-hidden="true" focusable="false">
      <path d="M11 5H5v22h6M21 5h6v22h-6" stroke="var(--accent)" />
      <path d="M16 10v12" stroke="var(--text)" />
    </svg>
  );
}

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {paths[name]}
    </svg>
  );
}
