const paths = {
  project: 'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z',
  star: 'm12 2 3.2 6.4 7.1 1-5.1 5 1.2 7L12 18l-6.4 3.4 1.2-7-5.1-5 7.1-1Z',
  history: 'M3 20h5v-5m0 5a10 10 0 1 1 5 1.9M12 6v6l4 3',
  more: 'M4 12h.4M12 12h.4M20 12h.4',
  export: 'M13 3h8v8M21 3l-11 11M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3',
  fields: 'M2 9V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4m0 6v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4m5-6v6m5-8v10m5-8v6',
  dependency: 'M4 3h6v5H4zM14 16h6v5h-6zM7 8v10.5h7M7 12h7m-3-3 3 3-3 3',
  close: 'm6 6 12 12M18 6 6 18',
  link: 'M10 13a5 5 0 0 0 7 .1l3-3a5 5 0 1 0-7-7l-2 2m3 6a5 5 0 0 0-7-.1l-3 3a5 5 0 0 0 7 7l2-2',
  undo: 'M3 5v6h6M3 11c3-6 14-7 17 2 1 3 0 5-1 6',
  redo: 'M21 5v6h-6m6 0C18 5 7 4 4 13c-1 3 0 5 1 6',
  menu: 'M3 6h18M3 12h18M3 18h18',
  collapse: 'M3 4v16M21 12H8m5-5-5 5 5 5',
  expand: 'M3 4v16M8 12h13m-5-5 5 5-5 5',
  down: 'm6 9 6 6 6-6',
  right: 'm9 6 6 6-6 6',
  plus: 'M5 12h14M12 5v14',
  check: 'm5 12 4 4L19 6',
  select: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 9 3 3 7-7',
  search: 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM16 16l5 5',
  folder: 'M2.5 6a2 2 0 0 1 2-2H9l2.5 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2ZM3 10h18',
  portfolios: 'M4 7h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1ZM9 7V4h6v3M3 12h18M11 12v2h2v-2',
  mine: 'm3 6 1.5 1.5L7 4m3 2h11M3 12l1.5 1.5L7 10m3 2h11M3 18l1.5 1.5L7 16m3 2h11',
  time: 'M12 7v5l3.5 2.5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  reports: 'M5 3h10l4 4v14H5zM9 17v-4m4 4v-7M14 3v5h5',
  load: 'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v5H3zM14 15h7v5h-7z',
  message: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2ZM7 9h10M7 13h6',
  file: 'M20 11 11 20a5.65 5.65 0 0 1-8-8l9-9a4.24 4.24 0 0 1 6 6l-9 9a2.12 2.12 0 0 1-3-3l8-8',
  admin: 'm12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6Zm-3.5 9 2.5 2.5 4.5-5',
  settings: 'm10 3 4 0 .6 2.2 1.9 1.1 2.2-.6 2 3.5-1.6 1.6V13l1.6 1.7-2 3.5-2.2-.6-1.9 1.1L14 21h-4l-.6-2.3-1.9-1.1-2.2.6-2-3.5L5 13v-2.2L3.3 9.2l2-3.5 2.2.6 1.9-1.1ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  logout: 'M11 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h6M10 12h11m-5-5 5 5-5 5',
  edit: 'm4 15 12-12 5 5L9 20l-6 1Zm9-9 5 5',
  delete: 'M3 6h18M5 6l1 15h12l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7.5 3v4m9-4v4M3 10h18m-13 5h2m4 0h2',
  gantt: 'M3 3v17h18M7 6h7M10 11h10M8 16h5',
  board: 'M3 4h7v16H3zM14 4h7v10h-7z',
  list: 'M3 6h1m4 0h13M3 12h1m4 0h13M3 18h1m4 0h13',
  people: 'M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM3 20c0-3.3 3-5 7-5s7 1.7 7 5M17 5a3 3 0 0 1 0 6m1 4q3 1 3 4',
  chart: 'M3 4v16h18M8 15v-5m5 5V4m5 11v-3',
  mail: 'M3 5h18v14H3zM3 6l9 7 9-7',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4.5 21a7.5 6 0 0 1 15 0',
  lock: 'M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM7.5 10V7a4.5 4.5 0 0 1 9 0v3M12 14v3',
  eye: 'M2 12q10-15 20 0-10 15-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  eyeOff: 'M3 3l18 18M9 5.5Q15 3 22 12l-3 3.5M5 8l-3 4q6 9 14 6M10 10a3 3 0 0 0 4 4',
  upload: 'M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5',
} as const

export type WorkspaceIconName = keyof typeof paths

export default function WorkspaceIcon({ name, size = 18 }: { name: WorkspaceIconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d={paths[name]} />
  </svg>
}
