/** `drive` is a shared drive: it opens as a folder does. */
export type Kind = 'drive' | 'folder' | 'pdf' | 'doc' | 'sheet' | 'slides' | 'image' | 'video' | 'audio' | 'file'

export type Item = { id: string; title: string; kind: Kind; modified: string }

export type View = {
  /** The open folder and those above it, one of the three places first. */
  path: { id: string; title: string }[]
  /** A title search over all of Drive; '' while browsing `path`. */
  search: string
  /** The kind of file to list; folders are always listed, to browse by. */
  filter: Kind | 'all'
  sort: 'newest' | 'name'
  items: Item[]
  /** Where the next page starts, folders before files; null when all is loaded. */
  next: { stage: 'folders' | 'files'; token: string } | null
  isLoading: boolean
  /** Drive is not here yet, and a server is still connecting. */
  isConnecting: boolean
  error: string
  /** Counts loads, so that an answer to an older one is dropped. */
  load: number
  picked: Item[]
}

declare module 'claude-code' {
  interface PluginState {
    'drive-picker': { view: Shaped<View> }
  }
}
