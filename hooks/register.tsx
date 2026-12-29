import { atom, read, update } from 'claude-code'
import type { EngineInterface, PromptFillResult, Register } from 'claude-code'

import type { Item, Kind, View } from '../types'
import { FOLDER_TYPE, ICONS, kindOf, ofKind } from './kinds'

const PANE = 'drive-picker'
// How long to wait for the app to place the pane, and how often to look, in ms.
const PLACE_WAIT = 3000
const PLACE_STEP = 100
// A tile's narrowest width and the space between tiles, in cells.
const TILE = 28
const GAP = 1
// What a tile spends beside its name: border, padding, icon, gaps and the ✓.
const TILE_CHROME = 10
// Drive answers short pages (5 items for 10 asked), so one load reads several:
// this many of files, after the folders, and never more than the limit in all.
const FILE_PAGES = 5
const PAGE_LIMIT = 20
// Characters of tiles to draw at most.
const DRAWN = 92_000
// A server's name differs by app and account, so Drive is known by its tools:
// the one server with all of these. Others may well have a `search_files`.
const DRIVE_TOOLS = ['search_files', 'list_shared_drives', 'read_file_content']

const ROOT = { id: 'root', title: 'My Drive' }
// Drive has no folder for these two: `request` knows them by these ids.
const SHARED = { id: 'shared', title: 'Shared with me' }
const DRIVES = { id: 'drives', title: 'Shared drives' }
const PLACES = [ROOT, SHARED, DRIVES]
const FILTERS: [Kind | 'all', string][] = [
  ['all', 'All types'],
  ['doc', 'Documents'],
  ['sheet', 'Spreadsheets'],
  ['slides', 'Presentations'],
  ['pdf', 'PDFs'],
  ['image', 'Images'],
  ['video', 'Videos'],
  ['audio', 'Audio'],
]
const SORTS: [View['sort'], string][] = [
  ['newest', 'Newest first'],
  ['name', 'Name'],
]
const EMPTY: View = {
  path: [ROOT],
  search: '',
  filter: 'all',
  sort: 'newest',
  items: [],
  next: null,
  isLoading: false,
  isConnecting: false,
  error: '',
  load: 0,
  picked: [],
}
const view = atom({ plugin: 'drive-picker', key: 'view' } as const, EMPTY, { shape: 'view-6' })

/** A control character in anything drawn makes the engine refuse the whole pane. */
const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()

const quote = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

/** Drive's UTC time as the person's own day, `Dec 19, 2026`. */
function day(iso: string) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function emptyText({ search, path, filter, next }: View) {
  if (next) return 'Nothing here so far.'
  if (search) return 'No files match.'
  if (path.at(-1)!.id === DRIVES.id) return 'You have no shared drives.'
  return filter === 'all' ? 'This folder is empty.' : 'No files of this type here.'
}

/** Cut here, as the desktop app's own `truncate-middle` cuts the end. */
function middle(text: string, room: number) {
  const chars = Array.from(text)
  if (chars.length <= room) return text
  const tail = Math.floor((room - 1) / 2)
  return `${chars.slice(0, room - 1 - tail).join('')}…${chars.slice(chars.length - tail).join('')}`
}

/** The name to call Drive by; undefined while it may still be connecting. */
async function driveServer($: EngineInterface) {
  // Servers first: one that connects between the two reads is then found below.
  const servers = await $.state.get({ plugin: 'engine', key: 'servers' })
  const names = new Set((await $.tool.list()).filter(t => t.mcp).map(t => t.name))
  const suffix = `__${DRIVE_TOOLS[0]}`
  const found = [...names]
    .filter(name => name.startsWith('mcp__') && name.endsWith(suffix))
    .map(name => name.slice('mcp__'.length, -suffix.length))
    .filter(server => DRIVE_TOOLS.every(tool => names.has(`mcp__${server}__${tool}`)))
  if (found.length > 1) throw new Error('More than one Google Drive is connected. Turn one off, then try again.')
  if (found[0]) return found[0]
  // A pending server lists no tools yet, so which of them is Drive is unknown.
  if (servers.value?.some(server => server.state === 'pending')) return undefined
  throw new Error('Google Drive is not connected in this session, or some of its tools are turned off.')
}

type Next = NonNullable<View['next']>

/** The read-only call that lists what is open. */
function request({ search, path, filter, sort }: View, stage: Next['stage']): { tool: string; args: Record<string, unknown> } {
  const { id } = path.at(-1)!
  if (!search && id === DRIVES.id) return { tool: 'list_shared_drives', args: {} }
  const where = search
    ? `title contains ${quote(search)}`
    : id === SHARED.id
      ? 'sharedWithMe = true'
      : `parentId = ${quote(id)}`
  const what =
    stage === 'folders'
      ? `mimeType = '${FOLDER_TYPE}'`
      : `mimeType != '${FOLDER_TYPE}'${filter === 'all' ? '' : ` and ${ofKind(filter)}`}`
  return {
    tool: 'search_files',
    args: {
      query: `${where} and ${what}`,
      excludeContentSnippets: true,
      ...(sort === 'newest' && { orderBy: 'modifiedTime desc' }),
    },
  }
}

async function fetchPage($: EngineInterface, server: string, open: View, { stage, token }: Next) {
  const { tool, args } = request(open, stage)
  const result = await $.mcp.call(server, tool, {
    ...args,
    pageSize: 50,
    ...(token && { pageToken: token }),
  })
  // The last block is the structured result's JSON, or the error's words.
  const text = result.content.at(-1)?.text ?? ''
  if (result.isError) throw new Error(clean(text) || 'Google Drive refused the request.')

  const page = JSON.parse(text || '{}') as {
    files?: { id: string; title?: string; mimeType?: string | null; modifiedTime?: string | null }[]
    sharedDrives?: { id: string; name?: string }[]
    nextPageToken?: string
  }
  const items = (page.files ?? []).filter(file => file?.id).map((file): Item => ({
    id: file.id,
    title: clean(file.title ?? '') || 'Untitled',
    kind: kindOf(file.mimeType ?? ''),
    modified: file.modifiedTime ?? '',
  }))
  const drives = (page.sharedDrives ?? []).filter(drive => drive?.id).map((drive): Item => ({
    id: drive.id,
    title: clean(drive.name ?? '') || 'Untitled',
    kind: 'drive',
    modified: '',
  }))
  const next: View['next'] = page.nextPageToken
    ? { stage, token: page.nextPageToken }
    : stage === 'folders'
      ? { stage: 'files', token: '' }
      : null
  return { items: [...drives, ...items], next }
}

const isPlace = (item: Item) => item.kind === 'folder' || item.kind === 'drive'

/** Drive may repeat a file across pages. Folders first, then as sorted. */
const merge = (old: Item[], more: Item[], sort: View['sort']) =>
  [...new Map([...old, ...more].map(item => [item.id, item])).values()].sort(
    (a, b) =>
      Number(isPlace(b)) - Number(isPlace(a)) ||
      (sort === 'newest' && (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0)) ||
      a.title.localeCompare(b.title),
  )

/**
 * Opens what is open afresh, with `opening` changed; with none, loads more of it.
 * Given `after`, only while that load is still the last one.
 */
async function load($: EngineInterface, opening?: Partial<Pick<View, 'path' | 'search' | 'filter' | 'sort'>>, after?: number) {
  let isMine = false
  const mine = await update($, view, v => {
    isMine = after === undefined || v.load === after
    if (!isMine) return v
    return {
      ...v,
      ...(opening && { ...opening, items: [], next: null }),
      isLoading: true,
      isConnecting: false,
      error: '',
      load: v.load + 1,
    }
  })
  if (!isMine) return
  const change = (fn: (v: View) => View) =>
    update($, view, v => (v.load === mine.load ? fn(v) : v))

  try {
    const server = await driveServer($)
    if (!server) {
      await change(v => ({ ...v, isLoading: false, isConnecting: true }))
      // Drive may have come just before that was set, with nothing left to hear.
      if (await driveServer($)) await load($, opening, mine.load)
      return
    }
    // Shared drives are one list, with no files after it.
    const isDrives = !mine.search && mine.path.at(-1)!.id === DRIVES.id
    let next: Next = mine.next ?? { stage: isDrives ? 'files' : 'folders', token: '' }
    let filePages = 0
    for (let n = 0; n < PAGE_LIMIT && filePages < FILE_PAGES; n++) {
      if (next.stage === 'files') filePages++
      const page = await fetchPage($, server, mine, next)
      const now = await change(v => ({ ...v, items: merge(v.items, page.items, v.sort), next: page.next }))
      if (now.load !== mine.load || !page.next) break
      next = page.next
    }
    await change(v => ({ ...v, isLoading: false }))
  } catch (error) {
    const message = clean(error instanceof Error ? error.message : String(error))
    await change(v => ({ ...v, isLoading: false, error: message }))
  }
}

const toggle = ($: EngineInterface, item: Item) =>
  update($, view, v => ({
    ...v,
    picked: v.picked.some(p => p.id === item.id)
      ? v.picked.filter(p => p.id !== item.id)
      : [...v.picked, item],
  }))

async function addToPrompt($: EngineInterface) {
  // Taken out at once, so that a second press finds nothing to add again.
  let picked: Item[] = []
  await update($, view, v => {
    picked = v.picked
    return { ...v, picked: [] }
  })
  if (picked.length === 0) return
  let filled: Partial<PromptFillResult> = {}
  try {
    const box = await $.prompt.read()
    const gap = /\S$/.test(box.text.slice(0, box.cursor)) ? ' ' : ''
    // JSON.stringify keeps a title someone else chose inside its quotes, on one line.
    const files = picked.map(p => `${JSON.stringify(p.title)} (Google Drive file ID: ${p.id})`)
    filled = await $.prompt.fill({ text: `${gap}${files.join(', ')} `, mode: 'insert' })
  } catch {
    // Said and undone below, as a refusal is.
  }
  if (!filled.isFilled) {
    const ids = new Set(picked.map(p => p.id))
    await update($, view, v => ({ ...v, picked: [...picked, ...v.picked.filter(p => !ids.has(p.id))] }))
    $.ui.toast(
      filled.refusal === 'unanswered'
        ? 'The files may not have been added. Check the prompt before adding them again.'
        : 'Could not add the files to the prompt. They are still selected.',
    )
  }
}

/**
 * A new chat can run the command before the app has attached to draw it. The
 * pane stays open meanwhile, so give the app a moment to place it.
 */
async function isPlacedSoon($: EngineInterface) {
  for (let waited = 0; ; waited += PLACE_STEP) {
    if ((await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)) return true
    if (waited >= PLACE_WAIT) return false
    await $.clock.sleep(PLACE_STEP)
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'drive-picker',
      description: 'Browse Google Drive and add files to the prompt',
      argumentHint: '[shared|drives]',
    })
    // A reload of this code cuts off a load, whose state stays: start it over.
    if ((await read($, view)).isLoading) void load($, {})
    return next(e)
  })

  on('command.run', { command: 'drive-picker' }, async ($, e) => {
    const opened = await $.ui.open({ id: PANE, title: 'Google Drive', focus: true, closeOnEscape: true })
    const asked = PLACES.find(place => place.id === e.args.trim().toLowerCase())
    const last = await read($, view)
    const path = asked ? [asked] : last.path
    const loaded = load($, { path, search: asked ? '' : last.search })
    const isPlaced = opened.isPlaced || (await isPlacedSoon($))
    await loaded
    if (isPlaced) return {}

    // Nowhere to draw (`claude -p`): say what the pane would show.
    const v = await read($, view)
    const rows = v.items.map(item => `${item.kind === 'folder' ? '[folder] ' : ''}${item.title}  ${day(item.modified)}`)
    return {
      text: [
        `No pane can open here (${opened.reason}). ${v.search ? `Results for “${v.search}”` : path.at(-1)!.title}:`,
        ...rows,
        v.error ||
          (v.isConnecting
            ? 'Still connecting…'
            : v.isLoading
              ? 'Still loading…'
              : v.next
                ? '(more not loaded)'
                : `(all ${rows.length} items)`),
      ].join('\n'),
    }
  })

  // Once a server has connected, or failed to, look for Drive again.
  on('state.set', { plugin: 'engine', key: 'servers' }, async ($, e, next) => {
    const result = await next(e)
    if ((await read($, view)).isConnecting) void load($, {})
    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Select, Progress } = $.ui.resolve(e)
    const v = await read($, view)
    const Svg = e.surface === 'desktop' ? $.ui.resolve(e).Svg : undefined
    // The muted fill each surface knows.
    const fill = e.surface === 'terminal' ? 'userMessageBackground' : 'promptBorder'
    const columns = Math.max(1, Math.floor((e.props.bodyColumns + GAP) / (TILE + GAP)))
    const width = Math.floor((e.props.bodyColumns - GAP * (columns - 1)) / columns)
    // Off the terminal letters run narrower than a cell, so more of a name fits.
    const nameRoom = Math.floor((width - TILE_CHROME) * (e.surface === 'terminal' ? 1 : 1.2))
    const here = v.path.at(-1)!
    // The engine cuts a pane off at 100,000 characters: stop short of it, and say so.
    let room = DRAWN
    const cut = v.items.findIndex(item => (room -= item.title.length + Math.min(item.title.length, nameRoom) + item.id.length + 46) < 0)
    const shown = cut < 0 ? v.items : v.items.slice(0, cut)
    const canLoadMore = !v.isLoading && v.error === '' && v.next !== null && cut < 0
    const isEmpty = !v.isLoading && !v.isConnecting && v.error === '' && v.items.length === 0

    const picture = (kind: Kind, size: number) =>
      Svg ? <Svg source={ICONS[kind].svg} alt={ICONS[kind].name} width={size} height={size} /> : <Text>{ICONS[kind].emoji}</Text>

    const tile = (item: Item) => {
      const isFolder = isPlace(item)
      const isPicked = v.picked.some(p => p.id === item.id)
      return (
        <Button
          key={`${isFolder ? 'open' : 'pick'}:${item.id}`}
          plain
          label={`${ICONS[item.kind].name}: ${item.title}${isPicked ? ', selected' : ''}`}
          onPress={() =>
            isFolder
              ? load($, {
                  // A search result's parents are unknown: it opens under My Drive.
                  path: [...(v.search ? [ROOT] : v.path), { id: item.id, title: item.title }],
                  search: '',
                })
              : toggle($, item)
          }
        >
          <Box
            key={`tile:${item.id}`}
            width={width}
            paddingX={1}
            paddingY="sm"
            gap={1}
            alignItems="center"
            borderStyle="round"
            borderColor={isPicked ? 'suggestion' : fill}
            backgroundColor={fill}
            hover={{ borderColor: 'suggestion' }}
          >
            <Box flexShrink={0}>{picture(item.kind, 24)}</Box>
            <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
              <Text weight="medium" wrap="truncate-end">
                {middle(item.title, nameRoom)}
              </Text>
              {!isFolder && (
                <Text size="caption" dimColor>
                  {day(item.modified)}
                </Text>
              )}
            </Box>
            {isPicked && (
              <Text color="suggestion" weight="bold">
                ✓
              </Text>
            )}
          </Box>
        </Button>
      )
    }
    const section = (title: string, items: Item[]) =>
      items.length > 0 && (
        <Box flexDirection="column" gap="sm">
          <Text dimColor size="footnote" weight="semibold">
            {title}
          </Text>
          <Box flexWrap="wrap" columnGap={GAP} rowGap="sm">
            {items.map(tile)}
          </Box>
        </Box>
      )
    /** A quiet text button; `isOn` fills it in, as the tab that is open. */
    const pill = (key: string, title: string, isOn: boolean, onPress: () => Promise<unknown>) => (
      <Button key={key} plain label={isOn ? `${title}, open` : title} onPress={onPress}>
        <Box
          key={`pill:${key}`}
          paddingX={1}
          paddingY="xs"
          borderStyle="round"
          borderColor={fill}
          {...(isOn && { backgroundColor: fill })}
          hover={{ borderColor: 'suggestion' }}
        >
          <Text weight={isOn ? 'semibold' : 'regular'} dimColor={!isOn}>
            {title}
          </Text>
        </Box>
      </Button>
    )
    const addButton = (key: string) => (
      <Button key={key} variant="primary" label="Add to prompt" onPress={() => addToPrompt($)} />
    )

    return (
      <Box flexDirection="column" gap="md">
        <Input
          key="search"
          placeholder="Search all of Drive by title"
          value={v.search}
          submitLabel="search"
          onSubmit={text => void load($, { search: clean(text) })}
        />
        <Box flexWrap="wrap" gap="sm" alignItems="center" justifyContent="space-between">
          <Box flexWrap="wrap" gap="sm">
            {PLACES.map(place =>
              pill(`place:${place.id}`, place.title, !v.search && v.path[0]?.id === place.id, () =>
                load($, { path: [place], search: '' }),
              ),
            )}
          </Box>
          <Box flexWrap="wrap" gap="sm">
            <Select
              key="filter"
              options={FILTERS.map(([value, label]) => ({ value, label }))}
              value={v.filter}
              onSelect={value => void load($, { filter: value as View['filter'] })}
            />
            <Select
              key="sort"
              options={SORTS.map(([value, label]) => ({ value, label }))}
              value={v.sort}
              onSelect={value => void load($, { sort: value as View['sort'] })}
            />
          </Box>
        </Box>
        {v.search !== '' ? (
          <Box gap="sm" alignItems="center">
            <Text size="heading" weight="semibold" wrap="truncate-end">{`Results for “${v.search}”`}</Text>
            <Button key="unsearch" label="Clear search" onPress={() => load($, { search: '' })} />
          </Box>
        ) : (
          v.path.length > 1 && (
            <Box flexWrap="wrap" gap="xs" alignItems="center">
              {v.path.slice(0, -1).map((folder, i) => (
                <Box gap="xs" alignItems="center">
                  <Button
                    key={`path:${folder.id}`}
                    plain
                    label={folder.title}
                    onPress={() => load($, { path: v.path.slice(0, i + 1), search: '' })}
                  >
                    <Box key={`crumb:${folder.id}`}>
                      <Text dimColor hover={{ underline: true }}>
                        {folder.title}
                      </Text>
                    </Box>
                  </Button>
                  <Text dimColor>›</Text>
                </Box>
              ))}
              <Text size="heading" weight="semibold">
                {here.title}
              </Text>
            </Box>
          )
        )}
        {v.picked.length > 0 && (
          <Box gap={1} paddingX={1} paddingY="xs" alignItems="center" borderStyle="round" borderColor="suggestion">
            <Box flexShrink={0}>
              <Text weight="semibold">{`${v.picked.length} selected`}</Text>
            </Box>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text dimColor wrap="truncate-end" maxLines={1}>
                {v.picked.map(item => item.title).join(', ').slice(0, 300)}
              </Text>
            </Box>
            <Box flexShrink={0} gap="sm">
              <Button key="clear" label="Clear" onPress={() => update($, view, now => ({ ...now, picked: [] }))} />
              {addButton('add')}
            </Box>
          </Box>
        )}
        {v.error !== '' && (
          <Box gap={1} alignItems="center">
            <Text color="error">{v.error}</Text>
            <Button key="retry" label="Try again" onPress={() => load($, v.next ? undefined : {})} />
          </Box>
        )}
        {v.isConnecting && (
          <Box gap={1} alignItems="center">
            <Text dimColor>Still connecting…</Text>
            <Button key="reconnect" label="Try again" onPress={() => load($, {})} />
          </Box>
        )}
        {section('Shared drives', shown.filter(item => item.kind === 'drive'))}
        {section('Folders', shown.filter(item => item.kind === 'folder'))}
        {section('Files', shown.filter(item => !isPlace(item)))}
        {v.isLoading && <Progress label="Loading" />}
        {isEmpty && (
          <Box flexDirection="column" alignItems="center" gap="sm" paddingY="xl">
            {picture(here.id === DRIVES.id && !v.search ? 'drive' : 'folder', 48)}
            <Text dimColor>{emptyText(v)}</Text>
          </Box>
        )}
        {cut >= 0 && (
          <Text dimColor>{`Showing the first ${shown.length}. Search, or pick one type, to find the rest.`}</Text>
        )}
        {(v.picked.length > 0 || canLoadMore) && (
          <Box justifyContent="center" gap="sm">
            {canLoadMore && <Button key="more" label="Load more" onPress={() => load($)} />}
            {v.picked.length > 0 && addButton('add-below')}
          </Box>
        )}
      </Box>
    )
  })
}
