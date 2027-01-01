<img src="build/icon.svg" width="96" alt="">

# Keepframe

**Come home with 2,000 photos, keep the best 100.** Keepframe is a fast, keyboard-driven desktop app for sorting the photos of an event: go through them one by one, compare similar shots side by side, copy your picks to a folder and trash the rest.

![An event in Keepframe, with favorites and rejected photos](docs/events.png)

- **Opens iPhone photos:** HEIC, Live Photos and HEVC videos, as well as JPEG, RAW and more
- **One list for all your events,** wherever their folders are, showing how many photos are left to decide
- **Finds similar shots,** also when people moved or you stepped aside, and compares up to four at once with linked zoom
- **Shows faces close up:** the same person from every shot side by side, with a hint when one is sharper or has closed eyes
- **Finds people, if you want:** see all photos of one person, give them a name, and copy them to a folder to share
- **Checks your picks:** favorites that look alike, and moments where you kept nothing
- **Works with your editor:** RAW and JPEG count as one photo, and your picks can be saved for Lightroom, darktable and digiKam
- **Private:** no account and no uploads. Everything stays on your computer
- **Careful:** originals are never edited, copies never overwrite anything, and deleting uses the system trash

![Two similar shots side by side](docs/compare.png)

Keepframe runs on Linux. Windows and macOS are not supported yet.

## Install (Ubuntu, Debian)

Download the `.deb` file from the [latest release](https://github.com/mugeshk97/keepframe/releases/latest) (64-bit Intel and AMD), then install it from the folder it is in:

    sudo apt install ./keepframe_*_amd64.deb

Then open **Keepframe** from the applications menu. This also installs `ffmpeg`, which is used for videos. To update, close the app and do the same with the new file. To uninstall, run `sudo apt remove keepframe`; the events list and marks are kept.

## Run from source

You need Node.js 22.12 or later, and `ffmpeg` for videos (`sudo apt install ffmpeg`).

    git clone https://github.com/mugeshk97/keepframe.git
    cd keepframe
    npm install
    npm start                      # add folders in the app
    npm start -- /path/to/photos   # or add and open one directly

On Ubuntu 24.04 and later, Electron's sandbox helper must belong to root. Run this once after each `npm install` that downloads Electron:

    sudo chown root:root node_modules/electron/dist/chrome-sandbox
    sudo chmod 4755 node_modules/electron/dist/chrome-sandbox

`npm run dist` builds the installer in `dist/`. An installed app and `npm start` share the same events and marks.

## What it opens

**Formats:** HEIC/HEIF, JPEG, PNG, WebP, GIF, AVIF, BMP, TIFF, and RAW (DNG, CR2, CR3, NEF, ARW and others, through their embedded preview). Videos: MOV, MP4, M4V, WebM, MKV, AVI, 3GP, MTS, MPEG and WMV.

**Videos:** played directly when possible. Others, such as iPhone HEVC, play from a temporary copy that is made while you watch and kept in the app's cache (HDR shown as SDR; 4K and HDR at 720p; above 35 fps at 30 fps). Originals are untouched. The next video is prepared in the background. This uses the `ffmpeg` installed on your system.

**Live Photos:** a photo and clip carrying the same Apple identifier appear as one photo. Trashing the photo also trashes its clip.

**RAW + JPEG:** a RAW file and the JPEG or HEIC the camera saved with it appear as one photo, marked **RAW**. Marks, copies, moves and the trash apply to both files. They are paired when they are in the same folder, have the same name, and both hold a capture date no more than two seconds apart; otherwise they stay separate. A JPEG you rejected before its RAW file was paired with it becomes undecided, so the RAW is never trashed by surprise.

**Edit files:** `.xmp` files (Lightroom, darktable, digiKam) and `.AAE` files (iPhone edits) go along when their photo is copied, moved or trashed. If another photo of the same name could need one too, it stays until that photo goes. Copying again adds edit files that are missing in the folder but never replaces one that is there.

**Dates:** the capture date in the photo, then a date in the file name, then the file's modified date. The details panel says when a fallback was used.

## Events

The first time you open Keepframe, a welcome page explains the steps and lets you practise on four pretend photos. You can see it again under **About > How it works**.

After that it opens on **Home**, which shows every event with a picture, its dates and how much is left to decide, the last one you opened first. If that one is not finished, it is the large one at the top, with **Continue**. The picture is one of your favorites once you have some. **Home** at the top of the sidebar brings you back at any time.

Keep each event in its own folder, anywhere on this computer. **Add folder…** puts it in the **Events** list (you can choose several at once), where it stays. Click an event to show only its photos, so marks, search and **Select all** never reach into another.

The list shows how many photos and videos are left to decide in each event, as of the last time it was open. Each event remembers its own folder for copies. The **⋯** beside an event renames it or takes it off the list; neither touches the folder, its photos or their marks. An event on a drive that is not connected stays in the list until the drive is back.

**If you moved or renamed an event's folder,** open the event and choose **Locate folder…** (also under **⋯**), then show Keepframe where it is now. Favorites, rejects and the event's settings come along. A file is recognized by its place in the folder and its size, together with its modified date or, if a copy lost that, its capture date. If some files are not found, Keepframe says how many and asks before going on. If you already added the folder again as a new event, remove that entry first; marks you made there are kept and win.

## Culling

Open the first photo in **Undecided** and go through them with the keyboard. When you are done, open **Rejected**, choose **Select all**, then **Move to trash**.

| Key | Open photo | Grid |
|---|---|---|
| P | Favorite, go to next | Favorite |
| X | Reject, go to next | Reject |
| U | Clear mark, go to next | Clear mark |
| F | Favorite on/off | Favorite on/off |
| M | Copy to a folder | Copy to a folder |
| Shift + M | Move to a folder | Move to a folder |
| B | Keep as best, reject its similar shots, go on (after a look in Compare if they only look alike) | |
| C | Compare similar shots | Compare |
| E (in Compare) | Faces close up, then the next person. Shift + E goes back | |
| S | Find photos like this one | Find photos like this one |
| Z | 100% at the mouse, kept while browsing | |
| Ctrl + Z | Undo a mark or a move | Undo a mark or a move |
| Delete | Move to trash | Move to trash |
| F11 | Full screen on / off | The same |
| ? | List of shortcuts | The same |
| Arrows | Previous / next | Move around |
| Space (grid) | | Select |
| Shift + arrows or click | | Select a range |
| Ctrl + click | | Add or remove one |
| Ctrl + A | | Select all in this view |
| Ctrl + F | | Search file names |
| Ctrl + plus, minus, 0 | Make the whole window larger, smaller or normal | The same |
| Space | Play / pause a video | |
| L | Play a Live Photo | |
| Esc | Leave full screen, then close | Clear selection, or go back |
| I, + / - / 0 | Details, zoom | |

**Similar** groups shots of the same scene taken within a minute of each other with the same camera. Photos without a capture date in the file are left out. Most groups are found by what the photos look like. That is a good guess but not a certain one, so for those, **B** in an open photo first shows the group in Compare, and **B** there keeps the best and goes on. Photos that have not been on the screen yet are never rejected this way: with more than four, **X** brings in the next one first. **Compare** shows up to four at once with linked zoom: 1–4 choose, X rejects and brings in the next, B keeps the best and rejects the rest.

**Faces:** in Compare, press **E** or choose **Faces** to see one person close up in every photo, equally large. **E** again goes to the next person, from left to right, and after the last one back to the whole photos. The mouse wheel zooms all of them, and **Z** shows that person at 100%. People are matched by where they stand, so this works for shots taken from about the same spot. If you have turned on **People** for the event, they are matched by who they are instead, wherever that is known. When people or the camera moved too much, Keepframe says that it is not clear, and **Other face** under that photo goes through the people in it. Use it too if the wrong person is shown. **Sharper face** or **Sharpest face** appears only when the difference is clear; slight blur is left to you.

**Closed eyes:** a photo in which someone may have closed eyes shows a small closed eye in the grid, and a note when it is open. This is a hint and no more. It misses some: in tests with portraits it noticed about 7 of 10 pairs of closed eyes. In group photos about half of its hints were wrong, mostly for people who were laughing, squinting or in poor light. Small and turned faces are not judged. Keepframe never rejects a photo because of it, and **B** keeps working as before.

Faces are looked for in groups of similar shots, and in the photos you open, at about one to two seconds per photo. Only their places, how closed the eyes are and how sharp they are is saved, on this computer. It does not say who someone is; for that, see **People**. Removing an event from the list deletes this too.

**People** sorts the photos of an event by who is in them. It is off until you choose **People > Find people**, separately for every event. Everyone who is in at least two photos then appears with a picture and the number of their photos. Choose someone to see only those; every view, **Select all** and **Copy to folder…** follow, and **Esc** or **Back** returns to the list. **⋯** gives a person a name.

- **Someone is there twice?** Give both the same name, and Keepframe asks whether to join them.
- **A photo of someone else?** Select it while you look at a person's photos and choose **Not …**. It will not be put there again.
- Ctrl + Z undoes the latest of these changes.

Expect mistakes. In a public family album of 589 photos, 6 of 851 faces that were seen from the front ended up with the wrong person, and nearly all faces of a person were together. Faces from the side do worse, above all those of young children, who are mixed up at times. Relatives can be too. Faces less than 32 pixels wide, people beyond the 20 largest faces of a photo, and videos are left out. So look through the photos before you share or delete anything by person.

Looking through the photos takes two to three seconds each, so an hour and a half for 2,000 photos of 12 megapixels, and 500 to 800 MB of memory while it runs. You can go on working, and it continues where it was after a restart.

To compare faces, Keepframe saves 128 numbers for each, made by a model that comes with the app, and a small picture of every person in the list. In many places, such descriptions of faces count as sensitive personal data. They stay on this computer in the app's data folder, are never used across events, and are deleted, along with the names, by **Stop and delete…** or when you remove the event from the list. Names are not written into photos or `.xmp` files.

**Find photos like this one** (S) shows everything in the event that looks like one photo, closest first, whenever it was taken and with whatever camera. **Esc** or **Back** returns.

**Check picks** is for the end. It lists favorites that look alike, in case one of them is enough, and groups of similar shots where you rejected every one. **Compare** helps to choose; there, **B** keeps only the chosen photo and rejects the others of that set, favorites included. **Fine as it is** takes a set off the list until you close the app. Nothing is marked unless you do it.

Keepframe looks at the photos in the background after opening an event, those taken close together first, and remembers the result. This uses small models that come with the app and run on the processor; no photo leaves the computer. For **Similar** and **Find photos like this one** it sees scenes, not people: two different people in front of the same wall can count as alike, and it does not know which photo is better.

Everything runs on this computer, and the app refuses all web requests. **Project page** in the About window opens in your browser.

Undo lasts until the app is closed or another event is opened. It cannot bring back trashed photos; restore those from the system trash.

To collect your picks, open **Favorites**, choose **Select all**, then **Copy to folder…**. The originals stay where they are, with their marks. Different files with the same name are kept side by side as `name (1)`, files the folder already has are not copied again, and Live Photo clips go with their photo. Copies start without a mark. Undo does not remove copies.

To move instead, press **Shift + M**. Moved favorites stay favorites, and Ctrl + Z moves them back.

**Use your picks in another app:** **Save picks…** writes a small `.xmp` file beside every marked photo of the event. Favorites get 5 stars and a pick flag; rejected photos get a reject flag and, except for RAW, a rating of -1. Stars you gave in another app are kept, and so is everything else in an `.xmp` file that is already there. Nothing is written until you ask, so save again after changing marks. Clearing a mark and saving again removes only what Keepframe wrote.

- **Lightroom Classic** (13.2 or later for flags) sees picks for RAW photos other than DNG. It expects those of JPEG, HEIC and DNG inside the photo, which Keepframe never changes. For new photos, save your picks before importing them. **For photos already in Lightroom, the order matters:** select them and choose **Metadata > Save Metadata to File**, then save your picks in Keepframe, then choose **Metadata > Read Metadata from File**. Without the first step, Lightroom may replace your edits with a file that does not have them.
- **darktable** reads them when photos are imported. Rejected RAW photos arrive without a mark. Photos already in darktable are left alone, as it keeps its own edits in these files.
- **digiKam** reads them once reading from sidecar files is turned on in its metadata settings.

This follows how these apps describe or implement reading `.xmp` files, but has not been tried in the apps themselves yet. Please [report](https://github.com/mugeshk97/keepframe/issues) what you find.

**Search and filters:** the bar above the photos narrows every view by words in the file name, by first and last day, by camera and, if it is turned on, by person. The counts on the left, **Select all** and the open photo's previous and next follow it.

**Full screen** (F11, or the button above an open photo) leaves only the photo on the screen, with a small heart or cross in the corner once it is marked. Move the mouse to bring the buttons back. All keys keep working, and **I** still shows the details.

Grid keys act on the whole selection when there is one. Rejecting only marks a photo; nothing moves until you trash it.

A file that changed after the folder was read is not trashed; use **Rescan** and look at it again. **Rescan** also retries photos that could not be displayed.

Originals are never edited. Delete uses the system trash after a confirmation. Favorites and rejects are saved immediately in the app's data folder (on Linux `~/.config/Keepframe`, or `~/.config/Photo Viewer` if you used the app under its earlier name), by file path, size and modified date. Moving, renaming or editing a single photo outside the app therefore clears its mark (for a whole event folder, use **Locate folder…**), and a different photo that later gets the same name starts undecided.

What a scan has read is saved every 15 seconds, so closing the app during a long first scan does not start it over. Thumbnails are limited to about 2 GB and full-size copies and converted videos to about 3 GB; those unused for longest go first.

## Contributing

Bug reports and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits and license

Created by [Mugesh Kannan K S](https://github.com/mugeshk97).

Keepframe is free and open source under the [MIT license](LICENSE). It builds on Electron, sharp, libheif, ExifTool and others, listed with their licenses in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). The photos in the screenshots are [credited here](docs/CREDITS.md).

The icon and logo are in `build/`: `icon.svg`, `icon-small.svg` for 16 and 24 pixels, and `logo-on-dark.svg` and `logo-on-light.svg`. The letters are drawn from Ubuntu Sans.
