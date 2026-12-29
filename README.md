# drive-picker

![drive-picker demo](drive-picker-demo.gif)

**Browse Google Drive in a pane beside your Claude Code chat, pick files, and add them to your prompt.** For Claude Code users who keep their docs in Drive.

**Read-only: it uses 2 Drive tools to look up files, and none that can change them.**

## How it works

1. `/drive-picker` opens a pane with your folders and files.
2. The mod finds your Google Drive connector by the tools it offers and uses its sign-in, so it never sees a password or token.
3. It loads folders first, then files, and keeps your selection as you move around.
4. **Add to prompt** puts each file's name and Drive ID at your cursor, and Claude reads the files through the connector.

**Stack:** TypeScript, Claude Code hooks and panes, Google Drive connector

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install drive-picker --marketplace yuvraj-del/drive-picker
```

From a shell:

```
claude plugin install drive-picker --marketplace yuvraj-del/drive-picker
```

In the desktop app, click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `yuvraj-del/drive-picker`, then **Add plugin**.

## Setup

Connect the Google Drive connector to your Claude account. The mod finds it by the tools it offers and uses its sign-in, so there is nothing else to configure.

## Use

- `/drive-picker` opens the pane where you left off in this chat. A new chat starts in My Drive.
- `/drive-picker shared` opens Shared with me.
- `/drive-picker drives` opens Shared drives.

Click a folder to open it and a file to select it. Files stay selected as you move around. **Add to prompt** puts each file's name and Drive ID at your cursor. Nothing is sent until you press Enter, and Claude then reads the files through the connector.

You can search titles across all of Drive, show one type of file, and sort by newest or by name. Escape closes the pane.

## What it can access

The mod is read-only. It calls two of the connector's tools, `search_files` and `list_shared_drives`, and never creates, changes, shares or deletes anything in Drive. It stores no credentials and contacts no other service.

The prompt includes each file's name and Drive ID. If a file is shared as "Anyone with the link," its ID is enough to open it, so check before sharing screenshots or chat logs.

## Limits

- Folders load first, then files, five pages at a time. **Load more** fetches the rest, up to several hundred items on screen. Past that, search or pick one type. Sorting by name covers only what has loaded.
- A type filter applies to files. Folders always show, so that you can browse.
- A folder opened from search results appears directly under My Drive in the path.
- If two Google Drive servers are connected, the mod asks you to turn one off.

## Development

There are 29 tests, covering slow or failed loads, an app that is slow to attach, odd file names, and accounts with no Drive or two.

```
claude plugin test .
claude plugin validate . --profile directory
```

This is an independent project, not made or endorsed by Google.
