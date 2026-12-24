import type { Kind } from '../types'

const GOOGLE = 'application/vnd.google-apps.'
const OFFICE = 'application/vnd.openxmlformats-officedocument.'

export const FOLDER_TYPE = `${GOOGLE}folder`

/** How each kind's MIME types begin: names a file's kind, and filters by it. */
const TYPES: Partial<Record<Kind, string[]>> = {
  folder: [FOLDER_TYPE],
  doc: [`${GOOGLE}document`, `${OFFICE}wordprocessingml`, 'application/msword'],
  sheet: [`${GOOGLE}spreadsheet`, `${OFFICE}spreadsheetml`, 'application/vnd.ms-excel', 'text/csv'],
  slides: [`${GOOGLE}presentation`, `${OFFICE}presentationml`, 'application/vnd.ms-powerpoint'],
  pdf: ['application/pdf'],
  image: ['image/', `${GOOGLE}drawing`],
  video: ['video/'],
  audio: ['audio/'],
}

export const kindOf = (mimeType: string): Kind =>
  (Object.keys(TYPES) as Kind[]).find(kind => TYPES[kind]!.some(type => mimeType.startsWith(type))) ?? 'file'

/**
 * A Drive query clause for the files of one kind. Drive answers `contains` with
 * nothing for its own types, so those are asked for whole.
 */
export const ofKind = (kind: Kind) =>
  `(${(TYPES[kind] ?? [])
    .map(type => `mimeType ${type.startsWith(GOOGLE) ? '=' : 'contains'} '${type}'`)
    .join(' or ')})`

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20">${body}</svg>`
const badge = (color: string, mark: string) =>
  svg(`<rect x="1" y="1" width="18" height="18" rx="3" fill="${color}"/>${mark}`)
const line = (d: string) =>
  `<path d="${d}" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`

/** `emoji` stands in where a surface draws no SVG, such as the terminal. */
export const ICONS: Record<Kind, { svg: string; emoji: string; name: string }> = {
  drive: {
    svg: svg('<rect x="1.5" y="4" width="17" height="12" rx="2" fill="#9aa0a6"/><circle cx="14.5" cy="12.5" r="1.3" fill="#fff"/><path d="M4.5 12.5h6" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>'),
    emoji: '🗄',
    name: 'Shared drive',
  },
  folder: {
    svg: svg('<path d="M1.5 5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2V15a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" fill="#7d848b"/><path d="M1.5 8.6a1.6 1.6 0 0 1 1.6-1.6h13.8a1.6 1.6 0 0 1 1.6 1.6V15a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" fill="#aab0b6"/>'),
    emoji: '📁',
    name: 'Folder',
  },
  pdf: {
    svg: badge('#ea4335', '<text x="10" y="13" text-anchor="middle" font-family="Arial,sans-serif" font-size="7.5" font-weight="700" fill="#fff">PDF</text>'),
    emoji: '📕',
    name: 'PDF',
  },
  doc: { svg: badge('#4285f4', line('M5 6.5h10M5 10h10M5 13.5h6')), emoji: '📄', name: 'Document' },
  sheet: { svg: badge('#34a853', line('M5 5.5h10v9H5zM5 10h10M10 5.5v9')), emoji: '📊', name: 'Spreadsheet' },
  slides: { svg: badge('#f29900', line('M4.5 6.5h11v7h-11z')), emoji: '📽', name: 'Presentation' },
  image: {
    svg: badge('#a142f4', '<path d="M3.5 15l4-5.5 3 3.6 2-2.4 4 4.3z" fill="#fff"/><circle cx="13.5" cy="6.5" r="1.6" fill="#fff"/>'),
    emoji: '🖼',
    name: 'Image',
  },
  video: { svg: badge('#ea4335', '<path d="M7.5 5.8v8.4l6.8-4.2z" fill="#fff"/>'), emoji: '🎬', name: 'Video' },
  audio: {
    svg: badge('#12a4af', `${line('M8 13.5V5.5l6-1v8')}<circle cx="6.5" cy="13.7" r="2" fill="#fff"/><circle cx="12.5" cy="12.7" r="2" fill="#fff"/>`),
    emoji: '🎵',
    name: 'Audio',
  },
  file: { svg: badge('#80868b', line('M6.5 4.5h4.5l3 3v8h-7.5zM11 4.5v3h3')), emoji: '📃', name: 'File' },
}
