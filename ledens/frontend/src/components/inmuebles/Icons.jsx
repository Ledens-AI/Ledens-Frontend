import React from 'react';

// Iconos en línea (trazo, 24×24): no dependen de fuentes externas y siempre se pintan.
const PATHS = {
  area: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  bed: 'M3 19v-8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8M3 15.5h18M3 19v1.5M21 19v1.5M7 9V7.5A1.5 1.5 0 0 1 8.5 6h2A1.5 1.5 0 0 1 12 7.5V9',
  bath: 'M4 12h16v2.5a4.5 4.5 0 0 1-4.5 4.5h-7A4.5 4.5 0 0 1 4 14.5V12ZM6 12V6.5a2 2 0 0 1 3.7-1M8 19l-1 2M16 19l1 2',
  elevator: 'M5 3h14v18H5zM12 3v18M8 9.5l1.5-2 1.5 2M13 14.5l1.5 2 1.5-2',
  garage: 'M3 10.5 12 4l9 6.5V20H3zM7 20v-6h10v6M7 17h10',
  parking: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM10 16.5V8h3.2a2.6 2.6 0 0 1 0 5.2H10',
  storage: 'm3 7.5 9-4 9 4v9l-9 4-9-4zM3 7.5l9 4 9-4M12 11.5v9',
  pool: 'M3 18c1.5 0 1.5 1 3 1s1.5-1 3-1 1.5 1 3 1 1.5-1 3-1 1.5 1 3 1 1.5-1 3-1M3 14c1.5 0 1.5 1 3 1s1.5-1 3-1 1.5 1 3 1 1.5-1 3-1 1.5 1 3 1 1.5-1 3-1M8 14V6.5a2 2 0 0 1 4 0M15 14V6.5a2 2 0 0 1 4 0M8 9.5h7',
  ac: 'M3 5h18v7H3zM7 8.5h10M6.5 15.5c0 1.5 1 1.5 1 3M12 15.5c0 1.5 1 1.5 1 3M17.5 15.5c0 1.5 1 1.5 1 3',
  wardrobes: 'M4 3h16v18H4zM12 3v18M9 11v2.5M15 11v2.5',
  spark: 'm12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
  pin: 'M12 21s7-6.2 7-11a7 7 0 0 0-14 0c0 4.8 7 11 7 11ZM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  phone: 'M6.6 3h3l1.4 4-2 1.3a11 11 0 0 0 5.7 5.7l1.3-2 4 1.4v3a2 2 0 0 1-2.2 2A15.5 15.5 0 0 1 4.6 5.2 2 2 0 0 1 6.6 3Z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  close: 'M6 6l12 12M18 6 6 18',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2.2 2.2L15.5 10',
  photo: 'M3 5h18v14H3zM3 16l5-4.5 4 3.5 3-2.5 6 5M8.5 10a1 1 0 1 0 0-.01',
  play: 'M8 5.5v13l11-6.5z',
  download: 'M12 4v11M7.5 11 12 15.5 16.5 11M5 19.5h14',
  menu: 'M4 7h16M4 12h16M4 17h16',
  tour: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM4 12h16M12 4c2.2 2.2 3.3 4.9 3.3 8S14.2 17.8 12 20M12 4C9.8 6.2 8.7 8.9 8.7 12s1.1 5.8 3.3 8',
  sliders: 'M9 6 4 12l5 6M15 6l5 6-5 6',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5.5M12 7.8v.4',
  home: 'M4 11 12 4l8 7v9H4zM10 20v-5h4v5',
  doc: 'M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 15.5h5',
  wrench: 'M14.5 6.5a4 4 0 0 0 4.9 4.9L21 13l-8 8-3-3 8-8zM10 9 3 16l3 3',
};

export default function Icon({ name, size = 22, className = '', label }) {
  return (
    <svg
      className={`inm-icon ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden={label ? undefined : 'true'} role={label ? 'img' : undefined} aria-label={label}
    >
      <path d={PATHS[name] || PATHS.check} />
    </svg>
  );
}
