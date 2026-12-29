import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'drive-picker',
  component: 'Pane',
  requestId: 'drive-picker',
  surface: 'desktop',
  props: {
    title: 'Google Drive',
    isFocused: true,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const folder = (id: string, title: string) => ({ id, title, mimeType: 'application/vnd.google-apps.folder' })
const file = (id: string, title: string) => ({ id, title, mimeType: 'application/pdf', modifiedTime: '2026-12-19T19:26:04Z' })
const FOLDERS = "mimeType = 'application/vnd.google-apps.folder'"
const FILES = "mimeType != 'application/vnd.google-apps.folder'"
type Args = { query: string; pageToken?: string; orderBy?: string }

const tools = (server: string, ...names: string[]) =>
  names.map(name => ({ name: `mcp__${server}__${name}`, description: '', mcp: true }))
const DRIVE = ['search_files', 'list_shared_drives', 'read_file_content']

const opens: any[] = []

/** Stands for the engine beneath the mod; `drive` answers each search_files call. */
function engine(on: any, drive: (args: Args, call: { server: string; tool: string }) => unknown, list: any = tools('claude_ai_Google_Drive', ...DRIVE), servers: any[] = [], opened: any = { isPlaced: true }) {
  opens.length = 0
  const fills: any[] & { isRefused?: boolean; isBroken?: boolean } = []
  on('command.register', () => ({ value: { command: 'drive-picker' } }))
  on('ui.open', (_: any, e: any) => {
    opens.push(e)
    return { value: opened }
  })
  on('state.get', { plugin: 'engine', key: 'servers' }, () => ({ value: { value: servers, version: 1 } }))
  on('ui.toast', () => ({ value: undefined }))
  on('tool.list', async () => ({ value: typeof list === 'function' ? await list() : list }))
  on('mcp.call', async (_: any, e: any) => {
    let answer: any = await drive(e.args, e)
    const only = /mimeType (!?=) 'application\/vnd.google-apps.folder'/.exec(e.args.query ?? '')?.[1]
    if (only && answer.files) {
      const isFolder = (f: any) => f.mimeType === folder('', '').mimeType
      answer = { ...answer, files: answer.files.filter((f: any) => isFolder(f) === (only === '=')) }
    }
    return {
      value:
        answer instanceof Error
          ? { isError: true, content: [{ type: 'text', text: answer.message }] }
          : { isError: false, content: [{ type: 'text', text: JSON.stringify(answer) }] },
    }
  })
  on('prompt.read', () => ({ value: { text: 'Summarise', cursor: 9 } }))
  on('prompt.fill', (_: any, e: any) => {
    if (fills.isBroken) throw new Error('no prompt box')
    if (fills.isRefused) return { isFilled: false }
    fills.push(e)
    return { isFilled: true, text: e.text, cursor: 0 }
  })
  return fills
}

/** Waits out a load that a handler started without awaiting. */
const settled = async (ui: any) => {
  for (let i = 0; i < 100 && (await ui.find({ type: 'Text', text: 'Loading' })); i++);
}
const run = ($: any, args = '') => $.command.run({ command: 'drive-picker', args })

test('follows short pages, drops repeats, puts folders first', async ($, on) => {
  engine(on, ({ pageToken }) =>
    pageToken === 'p2'
      ? { files: [file('f1', 'b.pdf'), folder('d1', 'Reports')] }
      : { files: [file('f1', 'b.pdf'), file('f2', 'a.pdf')], nextPageToken: 'p2' },
  )
  await run($)
  const ui = await $.ui.mount(PANE)
  const tiles = await ui.findAll({ type: 'Button', text: /Reports|\.pdf/ })
  expect(tiles.map(t => t.key)).toEqual(['open:d1', 'pick:f2', 'pick:f1'])
  const day = new Date(file('', '').modifiedTime).getDate()
  expect(await ui.findAll({ type: 'Text', text: `Dec ${day}, 2026` })).toHaveLength(2)
  expect(await ui.find({ key: 'more' })).toBeUndefined()
})

test('opens a folder, picks a file and adds it to the prompt', async ($, on) => {
  const queries: string[] = []
  const fills = engine(on, ({ query }) => {
    queries.push(query)
    return { files: query.includes("'d1'") ? [file('f1', 'say "hi"\nnow.pdf')] : [folder('d1', 'Reports')] }
  })
  await run($)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'open:d1' })
  await ui.press({ key: 'pick:f1' })
  expect(await ui.find({ type: 'Text', text: '✓' })).toBeDefined()
  await ui.press({ key: 'add' })
  expect(queries).toEqual([
    `parentId = 'root' and ${FOLDERS}`,
    `parentId = 'root' and ${FILES}`,
    `parentId = 'd1' and ${FOLDERS}`,
    `parentId = 'd1' and ${FILES}`,
  ])
  expect(fills[0].text).toBe(' "say \\"hi\\" now.pdf" (Google Drive file ID: f1) ')
  expect(fills[0].mode).toBe('insert')
  expect(await ui.find({ key: 'add' })).toBeUndefined()
})

test('a search is escaped, and a failure is shown with a retry', async ($, on) => {
  let query = ''
  engine(on, args => {
    query = args.query
    return query.startsWith('title') ? new Error('Quota exceeded.') : { files: [] }
  })
  await run($)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /folder is empty/ })).toBeDefined()
  await $.ui.input({ plugin: 'drive-picker', key: 'search', text: "Bob's \\ notes" })
  for (let i = 0; i < 50 && !(await ui.find({ key: 'retry' })); i++);
  expect(query).toBe(`title contains 'Bob\\'s \\\\ notes' and ${FOLDERS}`)
  expect(await ui.find({ type: 'Text', text: 'Quota exceeded.' })).toBeDefined()
  expect(await ui.find({ key: 'retry' })).toBeDefined()
})

test('a slow answer for a folder already left is dropped', async ($, on) => {
  let release = () => {}
  const held = new Promise<void>(done => (release = done))
  engine(on, async ({ query }) => {
    if (query.includes("'slow'")) {
      await held
      return { files: [folder('old', 'old.pdf')] }
    }
    return { files: [folder('slow', 'Slow')] }
  })
  await run($)
  const ui = await $.ui.mount(PANE)
  const slow = ui.press({ key: 'open:slow' })
  for (let i = 0; i < 50 && !(await ui.find({ key: 'path:root' })); i++);
  await ui.press({ key: 'path:root' })
  release()
  await slow
  expect(await ui.find({ key: 'open:slow' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /old\.pdf/ })).toBeUndefined()
})

test('says so when Drive is not connected', async ($, on) => {
  engine(on, () => ({ files: [] }), tools('notes', 'search_files'))
  await run($)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /not connected/ })).toBeDefined()
})

test('the tiles draw on every surface', async ($, on) => {
  engine(on, () => ({ files: [folder('d1', 'Reports'), file('f1', 'a.pdf')] }))
  await run($)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ key: 'open:d1' })).toBeDefined()
    expect(await ui.find({ key: 'pick:f1' })).toBeDefined()
    expect(await ui.findAll({ type: 'Svg' })).toHaveLength(surface === 'desktop' ? 2 : 0)
    await ui.unmount()
  }
})

test('finds Drive by its tools under any server id, past a look-alike', async ($, on) => {
  const called: string[] = []
  const answer = (_: Args, call: { server: string }) => {
    called.push(call.server)
    return { files: [file('f1', 'a.pdf')] }
  }
  engine(on, answer, [
    ...tools('files', 'search_files', 'read_file_content'),
    ...tools('0f9b2c44-1111-4222-8333-abcdefabcdef', ...DRIVE),
    ...tools('other__drive', 'search_files', 'list_shared_drives'),
  ])
  await run($)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ key: 'pick:f1' })).toBeDefined()
  expect([...new Set(called)]).toEqual(['0f9b2c44-1111-4222-8333-abcdefabcdef'])
})

test('two Drives are refused, not guessed between', async ($, on) => {
  engine(on, () => ({ files: [] }), [...tools('a', ...DRIVE), ...tools('b', ...DRIVE)])
  await run($)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /More than one Google Drive/ })).toBeDefined()
})

test('one bar sums up the selection, and both Add buttons add it', async ($, on) => {
  const fills = engine(on, () => ({ files: [file('f1', 'a.pdf'), file('f2', 'b.pdf')] }))
  await run($)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ key: 'add-below' })).toBeUndefined()

  for (const add of ['add', 'add-below']) {
    await ui.press({ key: 'pick:f1' })
    await ui.press({ key: 'pick:f2' })
    expect(await ui.findAll({ type: 'Text', text: '2 selected' })).toHaveLength(1)
    expect(await ui.findAll({ type: 'Text', text: 'a.pdf, b.pdf' })).toHaveLength(1)
    await ui.press({ key: add })
    expect(await ui.find({ key: add })).toBeUndefined()
  }
  expect(fills).toHaveLength(2)
  expect(fills[1].text).toBe(fills[0].text)

  await ui.press({ key: 'pick:f1' })
  await ui.press({ key: 'clear' })
  expect(await ui.find({ key: 'add' })).toBeUndefined()
  expect(fills).toHaveLength(2)
})

test('a long name is cut in the middle, and whole for a screen reader', async ($, on) => {
  const title = 'Quarterly planning notes final (230).pdf'
  engine(on, () => ({ files: [file('f1', title), file('f2', 'short.pdf')] }))
  await run($)
  const ui = await $.ui.mount(PANE)
  // 60 cells hold two tiles of 29, each with room for 22 characters.
  expect(await ui.find({ type: 'Text', text: 'Quarterly p… (230).pdf' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'short.pdf' })).toBeDefined()
  expect((await ui.find({ key: 'pick:f1' }))?.props.label).toBe(`PDF: ${title}`)
})

test('Shared with me and Shared drives list their own things', async ($, on) => {
  const calls: string[] = []
  engine(on, (args, { tool }) => {
    calls.push(`${tool} ${args.query ?? ''}`.trim())
    if (tool === 'list_shared_drives') return { sharedDrives: [{ id: 'team', name: 'Team Drive' }] }
    return { files: [file('f1', args.query.includes('team') ? 'in-team.pdf' : 'other.pdf')] }
  })
  await run($)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'place:shared' })
  await ui.press({ key: 'place:drives' })
  expect(await ui.find({ type: 'Text', text: 'Team Drive' })).toBeDefined()
  await ui.press({ key: 'open:team' })
  expect(await ui.find({ type: 'Text', text: 'in-team.pdf' })).toBeDefined()
  expect(calls.filter(call => !call.endsWith(FOLDERS))).toEqual([
    `search_files parentId = 'root' and ${FILES}`,
    `search_files sharedWithMe = true and ${FILES}`,
    'list_shared_drives',
    `search_files parentId = 'team' and ${FILES}`,
  ])
})

test('no shared drives is said plainly, and the command can open there', async ($, on) => {
  engine(on, () => ({}))
  await run($, 'drives')
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'You have no shared drives.' })).toBeDefined()
})

test('every page of folders comes before the first of files', async ($, on) => {
  const calls: string[] = []
  engine(on, ({ query, pageToken = '' }) => {
    const isFolders = query.includes(FOLDERS)
    calls.push(`${isFolders ? 'folders' : 'files'}${pageToken}`)
    if (!isFolders) return { files: [file('f1', 'a.pdf')], nextPageToken: `${calls.length}` }
    return pageToken ? { files: [folder('d2', 'Two')] } : { files: [folder('d1', 'One')], nextPageToken: '+' }
  })
  await run($)
  // Files stop after five pages, with more to load.
  expect(calls).toEqual(['folders', 'folders+', 'files', 'files3', 'files4', 'files5', 'files6'])
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'more' })
  expect(calls[7]).toBe('files7')
})

test('newest first by default; by name when asked; filtered by type', async ($, on) => {
  const asked: Args[] = []
  const at = (id: string, title: string, modifiedTime: string) => ({ ...file(id, title), modifiedTime })
  engine(on, args => {
    asked.push(args)
    return { files: [at('f1', 'a.pdf', '2024-01-01T08:00:00Z'), at('f2', 'b.pdf', '2024-01-01T08:00:00.500Z')] }
  })
  const order = async () => (await ui.findAll({ type: 'Button', text: /\.pdf/ })).map(b => b.key)
  await run($)
  const ui = await $.ui.mount(PANE)
  expect(asked.at(-1)!.orderBy).toBe('modifiedTime desc')
  expect(await order()).toEqual(['pick:f2', 'pick:f1'])

  await ui.select({ key: 'sort', value: 'name' })
  await settled(ui)
  expect(asked.at(-1)!.orderBy).toBeUndefined()
  expect(await order()).toEqual(['pick:f1', 'pick:f2'])

  await ui.select({ key: 'filter', value: 'pdf' })
  await settled(ui)
  expect(asked.at(-1)!.query).toBe(`parentId = 'root' and ${FILES} and (mimeType contains 'application/pdf')`)
  expect(asked.at(-2)!.query).toBe(`parentId = 'root' and ${FOLDERS}`)

  // Drive finds none of its own types with `contains`.
  await ui.select({ key: 'filter', value: 'doc' })
  await settled(ui)
  expect(asked.at(-1)!.query).toContain("(mimeType = 'application/vnd.google-apps.document' or mimeType contains '")
})

test('a pending server reads as connecting, then loads once Drive is there', async ($, on) => {
  const list = tools('notes', 'search_files')
  const servers = [{ name: 'claude.ai Google Drive', scope: 'claudeai', state: 'pending' }]
  engine(on, () => ({ files: [file('f1', 'a.pdf')] }), list, servers)
  await run($)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /Still connecting/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /not connected|empty/ })).toBeUndefined()

  list.push(...tools('claude_ai_Google_Drive', ...DRIVE))
  servers[0]!.state = 'connected'
  await ui.press({ key: 'reconnect' })
  expect(await ui.find({ key: 'pick:f1' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Still connecting/ })).toBeUndefined()
})

test('the command opens a pane that Escape closes, and says nothing', async ($, on) => {
  engine(on, () => ({ files: [] }))
  expect((await run($)).text).toBeUndefined()
  expect(opens).toHaveLength(1)
  expect(opens[0].closeOnEscape).toBe(true)
})

test('trying again after a failed Load more keeps what was loaded', async ($, on) => {
  let isDown = false
  let page = 0
  engine(on, ({ query }) => {
    if (query.includes(FOLDERS)) return { files: [] }
    if (isDown) return new Error('Quota exceeded.')
    page++
    return { files: [file(`f${page}`, `${page}.pdf`)], nextPageToken: `t${page}` }
  })
  const count = async () => (await ui.findAll({ type: 'Button', text: /\.pdf/ })).length
  await run($)
  const ui = await $.ui.mount(PANE)
  isDown = true
  await ui.press({ key: 'more' })
  expect(await count()).toBe(5)
  isDown = false
  await ui.press({ key: 'retry' })
  expect(await count()).toBe(10)
})

test('a date is the day it was here, not in UTC', async ($, on) => {
  const at = (id: string, modifiedTime: string) => ({ ...file(id, `${id}.pdf`), modifiedTime })
  // One of these is another day than UTC's wherever this runs, but in UTC itself.
  const times = ['2026-12-19T00:30:00Z', '2026-12-19T23:30:00Z']
  engine(on, () => ({ files: [at('early', times[0]!), at('late', times[1]!), at('none', '')] }))
  await run($)
  const ui = await $.ui.mount(PANE)
  for (const time of times)
    expect(await ui.find({ type: 'Text', text: `Dec ${new Date(time).getDate()}, 2026` })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Invalid/ })).toBeUndefined()
})

test('a load cut off by a reload starts over', async ($, on) => {
  let isStuck = false
  engine(on, async () => {
    if (isStuck) await new Promise(() => {})
    return { files: [file('f1', 'a.pdf')] }
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  await run($)
  const ui = await $.ui.mount(PANE)
  isStuck = true
  void ui.press({ key: 'place:shared' }).catch(() => {})
  for (let i = 0; i < 100 && !(await ui.find({ type: 'Text', text: 'Loading' })); i++);
  expect(await ui.find({ key: 'pick:f1' })).toBeUndefined()
  isStuck = false
  await $.session.start({ source: 'resume', cwd: 'C:/work' } as any)
  await settled(ui)
  expect(await ui.find({ key: 'pick:f1' })).toBeDefined()
})

test('control characters in names, searches and errors do not blank the pane', async ($, on) => {
  let query = ''
  engine(on, args => {
    query = args.query
    if (query.startsWith('title')) return new Error('Bad \u001b[31mrequest')
    return { files: [folder('d1', 'Re\u000bports'), file('f1', 'a\u0007b.pdf')] }
  })
  await run($)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ key: 'pick:f1' }))?.props.label).toBe('PDF: a b.pdf')
    await ui.unmount()
  }
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'open:d1' })
  await $.ui.input({ plugin: 'drive-picker', key: 'search', text: 'x\u0007y' })
  for (let i = 0; i < 100 && !(await ui.find({ key: 'retry' })); i++);
  expect(query).toContain("title contains 'x y'")
  expect(await ui.find({ type: 'Text', text: 'Bad  [31mrequest' })).toBeDefined()
})

test('a very long list stops with a word, and keeps its buttons', async ($, on) => {
  const id = (n: number) => `${n}`.padStart(33, 'x')
  let page = 0
  engine(on, ({ query }) => {
    if (query.includes(FOLDERS)) return { files: [] }
    page++
    return { files: Array.from({ length: 50 }, (_, i) => file(id(page * 50 + i), `A name of some length ${page * 50 + i}.pdf`)), nextPageToken: `${page}` }
  })
  await run($)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    for (let i = 0; i < 9 && (await ui.find({ key: 'more' })); i++) await ui.press({ key: 'more' })
    const tiles = await ui.findAll({ type: 'Button', text: /A name/ })
    expect(tiles.length).toBeGreaterThan(550)
    expect(await ui.find({ type: 'Text', text: new RegExp(`Showing the first ${tiles.length}\\.`) })).toBeDefined()
    await ui.press({ key: tiles[0]!.key! })
    expect(await ui.find({ key: 'add-below' })).toBeDefined()
    await ui.press({ key: 'clear' })
    await ui.unmount()
  }
})

test('a folder is not called empty while more pages remain', async ($, on) => {
  engine(on, ({ query }) => (query.includes(FOLDERS) ? { files: [] } : { files: [], nextPageToken: 't' }))
  await run($)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ key: 'more' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /empty/ })).toBeUndefined()
})

test('two quick presses add once; a refused add keeps the selection', async ($, on) => {
  const fills = engine(on, () => ({ files: [file('f1', 'a.pdf')] }))
  await run($)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'pick:f1' })
  await Promise.all([ui.press({ key: 'add' }), ui.press({ key: 'add-below' })])
  expect(fills).toHaveLength(1)
  fills.isRefused = true
  await ui.press({ key: 'pick:f1' })
  await ui.press({ key: 'add' })
  expect(await ui.find({ type: 'Text', text: '1 selected' })).toBeDefined()
  fills.isBroken = true
  await ui.press({ key: 'add' })
  expect(await ui.find({ type: 'Text', text: '1 selected' })).toBeDefined()
  expect(fills).toHaveLength(1)
})

test('an entry with no ID is left out, and spoils nothing else', async ($, on) => {
  engine(on, () => ({ files: [{ title: 'lost.pdf', mimeType: null }, { ...file('f1', 'a.pdf'), mimeType: null }] }))
  await run($)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ key: 'pick:f1' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'lost.pdf' })).toBeUndefined()
})

test('the open place is named as open', async ($, on) => {
  engine(on, () => ({ files: [] }))
  await run($, 'shared')
  const ui = await $.ui.mount({ ...PANE, surface: 'mobile' })
  expect((await ui.find({ key: 'place:shared' }))?.props.label).toBe('Shared with me, open')
  expect((await ui.find({ key: 'place:root' }))?.props.label).toBe('My Drive')
})

test('Drive connecting late does not undo a place opened meanwhile', async ($, on) => {
  let release = () => {}
  const held = new Promise<void>(done => (release = done))
  let asked = 0
  const list = async () => {
    asked++
    if (asked === 1) return tools('notes', 'search_files')
    if (asked === 2) await held
    return tools('claude_ai_Google_Drive', ...DRIVE)
  }
  engine(on, () => ({ files: [file('f1', 'a.pdf')] }), list, [{ name: 'claude.ai Google Drive', scope: 'claudeai', state: 'pending' }])
  const ui = await $.ui.mount(PANE)
  const first = run($)
  for (let i = 0; i < 200 && asked < 2; i++) await ui.find({ key: 'search' })
  expect(asked).toBe(2)
  await ui.press({ key: 'place:shared' })
  release()
  await first
  expect((await ui.find({ key: 'place:shared' }))?.props.label).toBe('Shared with me, open')
  expect(await ui.find({ key: 'pick:f1' })).toBeDefined()
})

const NO_SURFACE = { isPlaced: false, reason: 'no-surface: no surface is attached' }
const NAMED = tools('claude_ai_Google_Drive', ...DRIVE)

/** Runs the command to its end, moving the clock on while it waits. */
const runOut = async ($: any, clock: any) => {
  let answer: any
  void run($).then((a: any) => (answer = a))
  let waited = 0
  for (; waited < 10_000 && !answer; waited += 100) await clock.advance(100)
  return { answer, waited }
}

test('an app that attaches just after the command gets the pane, and no text', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, () => ({ files: [file('f1', 'a.pdf')] }), NAMED, [], NO_SURFACE)
  on('ui.panes', () => ({ value: [{ id: 'drive-picker', title: 'Google Drive', isPlaced: clock.now() >= 1000 }] as any }))
  const { answer } = await runOut($, clock)
  expect(answer).toBeDefined()
  expect(answer.text).toBeUndefined()
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ key: 'pick:f1' })).toBeDefined()
})

test('with no app to draw in, the wait ends and the files are listed', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, () => ({ files: [folder('d1', 'Reports'), file('f1', 'a.pdf')] }), NAMED, [], NO_SURFACE)
  on('ui.panes', () => ({ value: [{ id: 'drive-picker', title: 'Google Drive', isPlaced: false }] as any }))
  const { answer, waited } = await runOut($, clock)
  expect(waited).toBeLessThan(5000)
  expect(answer.text).toMatch(/No pane can open here/)
  expect(answer.text).toMatch(/\[folder\] Reports/)
  expect(answer.text).toMatch(/\(all 2 items\)/)
})

test('a load replaced by one still running is not reported as empty', async ($, on) => {
  const clock = mock.clock(on)
  let release = () => {}
  const held = new Promise<void>(done => (release = done))
  engine(
    on,
    async ({ query }) => {
      if (query.includes('sharedWithMe')) await new Promise(() => {})
      await held
      return { files: [file('f1', 'a.pdf')] }
    },
    NAMED,
    [],
    NO_SURFACE,
  )
  on('ui.panes', () => ({ value: [] }))
  const ui = await $.ui.mount(PANE)
  const first = runOut($, clock)
  for (let i = 0; i < 100 && !(await ui.find({ type: 'Text', text: 'Loading' })); i++);
  void ui.press({ key: 'place:shared' }).catch(() => {})
  for (let i = 0; i < 100 && (await ui.find({ key: 'place:shared' }))?.props.label !== 'Shared with me, open'; i++);
  release()
  const { answer } = await first
  expect(answer.text).toMatch(/Still loading/)
  expect(answer.text).not.toMatch(/all 0 items/)
})
