# 08 — Blueprint library

A local library of the user's blueprints, books and planners, kept between sessions. Decided by the user on 2026-11-29 ([00](00-overview.md#decisions-formerly-open-questions)): saving a document saves it to the library; the Library sits in the left side panel above Contents and Palette; saving an entry again overwrites it, and its undo history and agent chat persist with it; entries are organised in folders, with search.

**Status:** built: storage, saving, opening, the panel, the persistent undo history and the persistent agent chat (`src/core/library/`, `src/core/edit/history-file.ts`, `src/core/agent/chat-file.ts`, `src/main/library/`, `AgentService.setResume`, `store/library.ts`, `store/agent.ts` `persistChat` / `restoreChat`, `panels/LibraryPanel.tsx`, `components/SaveDialog.tsx`).

## Principles

- The library is local only: files in Electron's `userData`, never sent anywhere. Agent snapshots follow 07's rules as before.
- The main process owns the files (`src/main/library/`); the renderer reaches them only through the typed bridge (`library.*` in `src/core/ipc.ts`). Pure rules (index shape, sanitising, search, folder moves) live in `src/core/library/`.
- Everything read back from disk is untrusted: main sanitises the index with Zod, and an entry whose files fail to parse is reported, never crashes the app.
- An entry stores the **blueprint string** the codec writes (`encode`), so the stored item round-trips exactly (02 § Round-trip guarantee).
- Writes are atomic: write a temporary file next to the target, then rename it over the target.

## Storage

```
userData/library/
  index.json                 { version: 1, folders: Folder[], entries: EntryMeta[] }
  entries/<id>.txt           the blueprint string
  entries/<id>.history.json  the persisted undo history (§ Undo history)
  entries/<id>.chat.json     the agent chat (§ Agent chat)
  entries/<id>.sim.json      circuit debugger scenarios, breakpoints, watches (09 § Persistence)
  scenarios/                 the shared scenario library (09 § Scenario library)
  entries/<id>.variant.json  a variant's definition, instead of a string (10 § Library)
  entries/<id>.links.json    the entry's sub-blueprint instances (11 § Library)
```

- `index.json` is `version: 2` since folders replaced books (§ Folders and books). A version 1 index is read by giving every folder's children slots in the order the panel showed them (folders by name, then entries newest first), and is written as version 2 on the next change.
- `Folder`: `{ id, name, parent: id | null, slot, slotShell?, book? }`. Names are 1–100 characters, trimmed; siblings may share a name. `slot`, `slotShell` and `book`: § Folders and books.
- `EntryMeta`: `{ id, title, kind, folder: id | null, slot, slotShell?, createdAt, updatedAt, description? }`: `kind` is the root kind (`blueprint`, `blueprint_book`, `deconstruction_planner`, `upgrade_planner`; `blueprint_book` only until the entry is converted, § Folders and books); `title` defaults to the document title (root label, else file name, else kind) and can be renamed without changing the item's own label; `description` is the root description as plain text (first 500 characters) for search. Times are ISO strings. A variant has the kind `variant` and `base: id` (10 § Library). `uses?: id[]` lists the sources of the entry's sub-blueprints, computed by main at Save (11 § Library).
- The renderer calls main over one channel, `library:call`, naming the call (`list`, `read`, `create`, `update`, `readVariant`, `createVariant`, `updateVariant` (10 § Library), `renameEntry`, `moveEntry`, `removeEntry`, `createFolder`, `renameFolder`, `moveFolder`, `removeFolder`, and for folders as books `setFolderBook`, `importBook`, `readFolderTree`, § Folders and books); main checks every argument and answers `{ ok: true, value }` or `{ ok: false, message }` for a library error (missing entry, bad name, full library). Malformed arguments throw.
- Ids are random (`crypto.randomUUID()` in main), matched by `^[0-9a-f-]{36}$` before any path is built from them.
- Limits: a blueprint string up to 64 MB (the decode limit of 02), at most 10,000 entries and 1,000 folders.

## Saving and opening

- **Save** (toolbar, `Ctrl+S`): a document not in the library opens the **Save to library** dialog (title, prefilled with the document title; folder, default the folder selected in the Library panel, else the root). A document opened from the library, or saved before, is **overwritten** in place: the string, the title kept, `updatedAt` now. Saving marks the document clean (05 § Undo history), like a full export did before.
- **Save as new** (`Ctrl+Shift+S`): always the dialog, always a new entry; the document then belongs to the new entry. Not on a variant document: it is refused there, and **Detach variant** makes a new entry instead (10 § Library).
- **Open:** double-click or Enter on an entry opens it as a document (`OpenDocument.libraryId`), clean, with its undo history restored (§ Undo history). An entry already open is shown instead of opened twice.
- A document whose entry is deleted (from the panel, while it is open) is no longer linked to it: its next Save asks for a title and folder again.
- Saving the whole document is what the library stores; a book entry holds the whole book. Export (05 § Export) is unchanged and still marks a document clean when it is not in the library.

## Folders and books

Decided by the user on 2026-12-09 ([00](00-overview.md#decisions-formerly-open-questions)): a folder is the library's form of a blueprint book, and a book string is only an import and export format. Every blueprint and planner is its own entry with a stable id, so each one can be opened, used as a variant base (10) and used as a sub-blueprint source (11).

**Status:** built: the index fields, slot order and the pure conversion (`src/core/library/book.ts`: `explodeBook`, `assembleBook`, `bookName`, `editBookShell`; `slotChildren`, `nextFreeSlot`, `placeInSlot` in `src/core/library/index.ts`; `exportFolder` in `src/core/library/export.ts`), with the panel listing children in slot order; main's calls `importBook`, `readFolderTree`, `setFolderBook`, and `moveEntry` / `moveFolder` to a slot (`src/main/library/store.ts`). Not yet: the UI for them, converting old book entries, and removing book documents (05 § Blueprint and book commands).

- **Slots.** Every folder and every entry that is no variant has a `slot` (a whole number ≥ 0) in its parent folder, or in the root. Folders and entries share one slot order, like the items of a book, and the panel lists them in it. Slots may have gaps (a book's empty slots). Two children of one folder never share a slot: when an index read from disk has duplicates or misses a slot, the first child keeps its slot and the others take the next free slots after the folder's highest, in index order (past the highest slot, 999,999, the lowest free ones). A new or moved entry or folder takes the slot after the highest in its new parent. Variants have no slot; they show under their base.
- **`book`**: the book item the folder stands for, without its contents: the book's JSON with `blueprints` kept as an empty list, so its keys keep their order, holding `label`, `label_color`, `description`, `icons`, `active_index`, `version` and any key the app does not know (02 § Round-trip guarantee). At most 1 MB of JSON as UTF-8; a larger one, one with any `blueprints` item, or one whose `item` is not `blueprint-book` is dropped. A folder made in the app has none until one of those is set.
- **Name and label.** A folder's `name` is the book's label, trimmed and cut to 100 characters, or "Blueprint book" when the book has no label (`bookName`). The full label stays in `book`.
- **`slotShell`**: when a book slot object is not exactly `{ <kind>: item, index }` in that order (05 § Blueprint and book commands), the slot object with the item replaced by `null`, so exporting writes it back the same. Folders have a `slotShell` too, for the slot their book sat in. No corpus book needs one.
- **Import** (`explodeBook`): a book becomes a folder (named by `bookName`, its `book` as above) whose children are its slots: a nested book becomes a subfolder, every other item an entry holding the item's own string (`{ <kind>: item }`) with the item's slot. An entry's title is its item's label, trimmed and cut to 100 characters, else the kind's name ("Blueprint", "Deconstruction planner", "Upgrade planner"). A slot that holds no item, or whose `index` is not a whole number, is left out and counted, so the import can say so.
- **Moving to a slot:** `moveEntry(id, folder, slot?)` and `moveFolder(id, parent, slot?)` put the child on `slot` of the target, also within its own folder; a child already there moves up one, and so on up to the first gap, so later gaps stay (`placeInSlot`). The folder's `active_index` follows the item it pointed at. A move that would push a slot past 999,999 is refused. Without `slot`, a child moving to another folder takes the slot after the highest there. A child moving to another folder loses its `slotShell`.
- **Folder book fields:** `setFolderBook(id, { description?, icons?, activeSlot? })` sets them on the folder's `book` as the game writes them (`editBookShell`: the key order and icon form of 05 § Blueprint and book commands; an empty description removes the key). A folder without a book gets `{ blueprints: [], item: 'blueprint-book', label: <name>, active_index: 0 }` first. Renaming a folder that has a book sets its `label`. A book that would pass 1 MB is refused.
- **Import** through main: `importBook(parent, book)` takes the decoded book (the renderer decodes and migrates the string as for any import), explodes it, encodes each item, checks the limits (entries, folders, the size of each string and book), and writes the folder tree at the end of `parent`, all in one change; on a failure the files it wrote are removed. It answers `{ folder, folders, entries, skipped, moved }`.
- **Export** through the renderer: `readFolderTree(id)` answers the folder's tree in slot order with each entry's string and its variants' definitions, and the titles of entries and variants whose files could not be read (`unreadable`). The renderer builds the book with `exportFolder(tree, variants, version, db)`, which resolves variants with the game data it has. `variants` is the user's answer when the folder holds any (00 § Decisions): `base` leaves them out; `nested` puts a base with variants in its slot as a book of the base and its variants (as Export with variants, 10 § Library); `alongside` puts each base's variants, by title, in the slots after it, moving the later slots up by as many. Entries whose string cannot be decoded are left out and named (`broken`), with the unreadable ones.
- **Export** (`assembleBook`): a folder becomes its `book` (or a new book `{ blueprints, item: 'blueprint-book', label, active_index: 0, version }` for a folder without one, labelled with its name and with the highest `version` of its items; renaming a folder that has a `book` sets the book's `label` to the new name; a `book` without `version`, as the app makes them, gets its items' highest), and `blueprints` holding one slot per child in slot order: entries as their items, subfolders as nested books. A slot is written `{ <kind>: item, index }`, or into its `slotShell`. Exploding a book and assembling it again gives the same JSON, key order included, for every book in the corpus.

## Library panel

The **Library** tool window is the first entry of the left stripe (04 § Side panels), above **Blueprint** (Contents and Palette).

- A **search** field filters entries by every word of the query (case-insensitive) against the title, the description and the folder path; matching entries show with their folder path, folders are hidden while searching.
- Without a query: the folder tree, each folder's folders and entries mixed in slot order (§ Folders and books), folders collapsible (their open state remembered per session).
- Each entry row: kind badge, title, and the time it was last saved. The open document's entry is highlighted.
- Clicking a folder selects it (new folders and the Save dialog's default go there) and opens or closes it; clicking the empty area below the tree selects the root.
- Actions: **New folder** (header button; inside the selected folder, named "New folder" and in rename mode at once); **Rename** (F2 or the row's menu; inline field: Enter commits, Escape cancels) for entries and folders; **Delete** (Delete key or the row's menu, with a confirmation naming the entry, or the folder and how many entries it holds, which are deleted with it); **Move** by dragging an entry or folder onto a folder or onto the root area. A folder cannot move into itself or its own subfolder. Blueprints and variants also have **Place as sub-blueprint** and, when used, **Used by…**, and can be dragged onto the canvas (11 § Canvas and UI); the delete confirmation names how many blueprints use the entry.
- Test ids: `tab-library`, `library-panel`, `library-search`, `library-new-folder`, `library-entry` (with `data-id`), `library-folder` (with `data-id`), `library-rename-input`, `save-button`, `save-dialog`, `save-title`, `save-folder`, `save-submit`.

## Undo history

The undo history (05 § Undo history) of a library entry is saved with it, so after reopening the app Ctrl+Z still steps back through earlier sessions.

- Saved at every Save, next to the string: `{ version: 2, history }` (`historyFile`; patch paths start at the edit state, 10 § Edit state. Version 1 files, from before, are read by putting `'envelope'` in front of every path, and are written as version 2 on the next save), where `history` is the document's `History` (undo and redo entries with their Immer patches, inverse patches, key orders, labels, active paths and times; `cleanId` the step that was saved; `nextId`). The history limit (200 steps) applies as in a session. When the JSON would pass 32 MB (a few huge pastes), redo steps go first, then the oldest undo steps.
- Main validates the history it is given and the file it reads (`readHistoryFile`: Zod, plus unique step ids below `nextId`); an invalid one is not written, or reads as none, and the entry opens with an empty history. A save without a history removes the old file.
- Restored steps are applied lazily, when the user undoes or redoes. A step whose patches no longer apply to the document clears the undo and redo stacks with the notice "The saved undo history no longer fits this blueprint, so it was cleared." rather than half-applying it.
- Not saved: the selection, the camera, and steps made after the last Save (an unsaved document is not written anywhere).

## Agent chat

Once a document is in the library, its agent chat persists (07 § New chat and history).

- `entries/<id>.chat.json`: `{ version: 1, sessionId?, transcript, history }` (`chatFile`): the current transcript, the archived chats (History, newest 50), and the ACP session id of the current chat. It is written whenever a turn ends (or fails), New chat is pressed, or the document is saved (not on every streamed chunk), and only for documents with a `libraryId`. Stored transcripts never show a running turn or an answerable permission request, and keep their newest 5,000 items.
- `entries/<id>.sim.json`: the debug config of each blueprint of the entry, by book path (09 § Persistence). Written 500 ms after a change to it and when the entry is created, validated on read and write, and deleted with the entry.
- Main validates the chat on write and on read (`readChatFile`: Zod for every transcript item kind); a malformed one is refused or reads as none. It is deleted with its entry.
- On open, the transcript and history are restored, and the renderer tells main the session to resume (`agent.setResume(docId, sessionId)`). The document's next session starts with `session/resume` (same `cwd` rules as `session/new`: a fresh scratch folder; the Claude adapter finds the session in any project folder) when the agent advertises `sessionCapabilities.resume` (the Claude adapter does), so the agent remembers the conversation. When the agent cannot resume it (or does not support it), a new session starts with the instructions, and the restored transcript stays above it as a record. The resumed session's id is the saved one, so it is saved again unchanged.
- New chat archives the chat, forgets the session to resume, and saves the chat file. Saving a document into the library for the first time adopts its in-memory chat.
