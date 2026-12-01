# Treewright

A small app for auditing a folder structure visually and planning a reorganisation.

- **Read-only.** It only reads folder names (and counts files, without listing them). It never creates, moves, renames or deletes anything. The only other things it does are open Explorer windows and show the Windows folder picker when you ask it to.
- **Current structure**: a mind-map of every folder under a path. Files are not shown.
- **Draft structure**: a copy you can edit. Add, rename, delete, or drag a folder onto another to move it.
- **Change plan**: numbered, step-by-step instructions to turn the current structure into the draft, in a safe order. You can tick steps off, show the equivalent PowerShell commands, show one full PowerShell script for the whole plan (copy it or download it as a `.ps1`; run it with `-WhatIf` first for a dry run that changes nothing, and it asks before each deletion), copy it, download it as Markdown, or print/save it as a PDF.

### Making the changes directly in Dropbox, OneDrive or SharePoint

If the scanned folder is synced from Dropbox, OneDrive or a SharePoint library, the full script can make the changes online instead of on this PC. Choose **Dropbox (online)** or **OneDrive / SharePoint (online)** next to *PowerShell script*. The online service then moves the folders itself, so nothing has to sync up from this PC and back down again; each PC's sync app just applies the moves.

- **Mapping.** Treewright guesses which local folder matches the top of the cloud storage, e.g. `C:\Users\you\Dropbox` or `C:\Users\you\OneDrive - Company`. Check the "Top folder online" line. For a synced SharePoint library, set the local folder to the library's folder on this PC, then enter the site address (e.g. `https://company.sharepoint.com/sites/Projects`) and the library name (usually `Documents`). Shortcuts to other people's shared folders ("Add shortcut to My files") can't be used; map to the library itself.
- **No extra software.** The scripts call the Dropbox API and Microsoft Graph directly with PowerShell's built-in `Invoke-RestMethod`.
- **Signing in** needs an app registered once, in your own Dropbox or Microsoft 365 account. The steps are at the top of each script. Dropbox opens its sign-in page and you paste back a code. Microsoft shows a code to enter at microsoft.com/devicelogin. You can also pass `-AccessToken` if you already have one.
- **Safety.** Same as the local script: a `-WhatIf` dry run signs in and checks that every starting folder is there without changing anything; the script stops at the first problem; it never moves a folder onto an existing one; and it asks before each deletion. Deleted folders go to Dropbox's deleted files, or to the OneDrive / SharePoint recycle bin.
- Let the sync app on this PC finish before running, so the cloud matches what was scanned. Rescan once it has caught up afterwards.
- The mapping and sign-in IDs are saved in the project file, never in the browser.

## Running it

There are two ways to run Treewright. Both are read-only and work the same once a folder is scanned.

### In the browser (no install)

Open **https://thatmichaelguy.github.io/treewright/** in **Edge or Chrome**, click **📁 Choose folder…** and pick the folder. The browser reads it on this computer: nothing is uploaded, and the page has no server behind it. You can also install it as an app (the install icon in the address bar) so it opens in its own window and works offline. A short note about these differences pops up on the first visit; click **🌐 Browser version** at the top to see it again.

Because a web page can only see what you pick, the browser version differs from the local one in a few ways:

- The browser only tells the page the folder's *name*, so it asks for the folder's full path (e.g. `S:\Projects`). That path is only used to write the change plan and scripts.
- The browser asks for permission to view the folder. It is read-only: the page never asks to edit it. Some system folders (like the root of `C:\` or your Windows folder) can't be picked.
- **Open in Explorer** copies the path instead, so you can paste it into Explorer's address bar.
- Dates come from files' modified dates, as in the local version. An empty folder's own date can't be read, so its date shows as unknown.
- Firefox and Safari can't pick folders the same way. There, folders with no files anywhere inside them aren't shown, and the browser may say it is "uploading" the files (it isn't).

The site is published from the `public/` folder by the GitHub Actions workflow in `.github/workflows/pages.yml` on every push to `main`.

### Locally, with Node.js

Requires [Node.js](https://nodejs.org) (no other installs needed). This version can scan any path, including `\\server\share` paths, without picking it in a dialog, and **Open in Explorer** opens Explorer directly.

Double-click **`start.bat`**. It opens http://localhost:4317 in your browser. Or run:

```bash
node server.js
```

The server only listens on this computer (`127.0.0.1`).

## Using it

1. Paste a folder path (e.g. `S:\Projects` or `\\server\share\Jobs`) and press **Scan**, or click **📁 Browse…** to pick the folder in the normal Windows "Select Folder" dialog. You can type or paste paths and network locations into the dialog's address bar too. The chosen folder is scanned straight away.
   - **Depth** limits how many levels are scanned (default 8). Folders at the limit are still shown, but nothing inside them is scanned.
   - **Skip system folders** hides folders starting with `.` `$` `~`, plus `System Volume Information` and `$Recycle.Bin`.
2. Explore: drag to pan, scroll to zoom, and click the round badges to expand or collapse. Use **1 / 2 / 3 / All** to set how many levels are open, or **−1 / +1** (or the `−` / `+` keys, including on the numpad) to step one level at a time. The `Level 2 / 5` indicator shows how many levels are open out of the deepest. Use **Mind map / Tree** to switch layout.
   - **Keyboard:**
     - **↑ / ↓** move to the folder above or below at the same level.
     - The arrow pointing **away from the centre** goes into a folder, opening it if it's collapsed. That's → for branches on the right of the mind map and ← for branches on the left.
     - The arrow pointing **towards the centre** goes up to the parent folder.
     - **Shift** + arrow adds folders to the selection as you go.
     - **Space** expands or collapses the selected folder.
     - **D** turns "don't show deeper" on or off for the selected folder(s).
   - **📂 Open in Explorer** (in the side panel) opens the selected folder in Windows Explorer. In the draft, it opens the folder where it is on disk today. For a folder that doesn't exist yet, it opens the nearest existing parent folder. In the change plan, the 📂 next to each step opens the folder you'll be working in for that step.
   - **⇥ Hide panel / ⇤ Show panel** (top right) collapses the side panel to give the map the full width.
3. **Don't show deeper:** for folders like `Jobs` that hold hundreds of similar folders, select the folder and click **⊘ Don't show deeper than this**. Its contents are hidden and a `⊘ 120` badge shows how many subfolders are inside. The next Scan won't look inside it, which also makes scans faster. Marked folders are listed in the side panel (click empty space on the map to see it), where **Show** turns the mark off again; press Scan afterwards to load the deeper levels. Marks are kept when you rescan the same folder and are saved in the project file. In the draft, a marked folder still moves, renames or deletes with all its contents.
4. **Selecting several folders:** `Ctrl`+click (or `Shift`+click) to add or remove folders from the selection. **Select its subfolders** (in a folder's side panel) selects every folder directly inside it. **Select all found** (next to the search box) selects every search or highlight result. With several folders selected, the side panel offers bulk actions:
   - in both views: **Don't show deeper**, **Show deeper again**, **Collapse all** and **Expand all**
   - in the draft: **Move all to…**, **Delete all**, and **Apply note to all**

   Dragging any selected folder in the draft drags the whole selection. `Del` and `M` also work on the whole selection, and `Esc` clears it.
5. **Stale folders:** a folder is *stale* when no file inside it (directly or in any subfolder at any depth) has been **modified** within the number of months set in the toolbar (**Stale after [12] months**, default 12). Stale folders appear greyed out and italic. The side panel shows each folder's **Last change** date, and **Highlight… → Stale folders** finds the top of each stale branch. Use **Select all found** after that to, for example, move them all into an Archive folder in the draft. Deletion steps in the change plan also show the last change date.
   - Dates need **Check dates** ticked when you scan (it's on by default, but a little slower on big network shares). File names are still never shown.
   - **Inside "don't show deeper" folders**, dates are still checked: the scan looks through each subfolder (e.g. each job) for its newest date, but sends back nothing else. The badge then reads `⊘ 120 · 60 stale`. Select the folder to see the list of stale subfolders, oldest first. **Copy list** copies their paths and dates, and **Select these** selects them so that, in the draft, you can **Move all to…** an Archive folder.
   - A folder is only marked stale if all of it was checked. Folders cut off by the Depth limit or by access errors count as *unknown* rather than stale, because something newer could be hiding inside.
   - Only a file's **modified** date counts. Saving or creating a file counts as activity; opening or reading one doesn't. Files copied in from elsewhere keep their original modified date, so old files copied into a new folder still count as old. Deleting or renaming items doesn't count either, because a folder's own date is reset when it's copied. An empty folder uses its own date, since it has nothing else.
6. Audit: use **Highlight…** to find empty folders, very deep folders, long paths (Windows has a 260-character limit), folder names used in more than one place, or folders that couldn't be read.
4. Open **Draft structure** and make your changes. Select a folder to rename, add a subfolder, move or delete it, and add a reason (the reason appears in the plan).
   Shortcuts: `F2` rename · `N` new subfolder · `M` move · `Del` delete · `Ctrl+Z` undo · `Esc` cancel a move.
5. Open **Change plan** for the instructions.

### Saving your work

Nothing you decide is cached in the browser. That includes the draft, the "don't show deeper" marks, ticked plan steps, and the stale setting. It all lives only in the open page until you save it, together with the scan, to a `.treewright.json` project file (project files saved under the old name, `.foldermap.json`, still open). Reopen it later, or share it with a colleague, with **Open project…**. Opening a project doesn't need access to the original folders.

- **Save** (`Ctrl+S`): the first time, it asks where to save. After that it saves straight over the same file. The file's name is shown next to the buttons. After **Open project…**, Save writes back to the file you opened.
- **Save as…** (`Ctrl+Shift+S`): saves a copy to a new file. From then on, Save writes to that new copy.
- Scanning a *different* folder starts a new project, so the next Save asks for a file name again.
- Saving over an existing file needs **Edge or Chrome**. The first time you save over a file you opened, the browser may ask for permission to edit it. In other browsers, Save and Save as… download a new copy each time.
- **Save •** (with a dot) means you have unsaved changes. The browser warns you before you close or reload the page, and the app asks before you scan a different folder or open another project.
- Rescanning the *same* folder keeps your draft, marks and ticks.
- The only things the browser remembers are the list of recently scanned paths, which appears as suggestions in the path box, and (in the browser version) whether you ticked "Don't show this again" on the welcome note.

## How the plan is ordered

- Steps run from the top of the tree down, so a destination folder always exists before anything is moved into it.
- If a name is still taken when it's needed (for example, two folders swap names, or a folder takes the name of one being deleted), the plan first gives the old folder a temporary name.
- A rename that only changes upper/lower case goes through a temporary name, because Windows treats it as the same name.
- Deletions come last, after any subfolders you're keeping have been moved out. Each deletion shows how many files were inside at scan time.
