# Contributing

Bug reports, ideas and pull requests are welcome. For a larger change, please open an issue first so we can agree on it before you spend time.

## Set up

You need Node.js 22.12 or later and `ffmpeg`. [Run from source](README.md#run-from-source) has the steps, including one for Electron's sandbox on Ubuntu 24.04.

    npm test        # quick, no window
    npm start       # the app
    npm run dist    # the installer, in dist/

`npm start` shares its events and marks with an installed Keepframe. To keep them apart, run `npm start -- --user-data-dir=/tmp/keepframe-dev`. Try changes on copies of photos, not your only originals.

## How it is put together

Plain JavaScript with no build step.

- `src/main.js`: the window, and every command it can ask for
- `src/library.js`: reading a folder, marks and undo
- `src/batch.js`, `src/move.js`: copying, moving and trashing files
- `src/sidecar.js`: `.xmp` and `.AAE` files, and what is written for other apps
- `src/events.js`: the events list
- `src/render.js`, `src/heic.js`, `src/video.js`: pictures and videos
- `src/similar.js`: which photos look alike, and what to check before finishing
- `src/embedder.js`, `src/litert.js`: run the models in processes of their own
- `src/embed-worker.js`, `src/looks.js`: what photos look like, and its saved results
- `src/face-worker.js`, `src/faces.js`, `src/notes.js`, `src/facing.js`: the same for faces, and what is made of them
- `src/people.js`, `src/grouping.js`: who is in the photos of an event, what the user said about it, and how faces are sorted into people
- `src/renderer/`: what you see
- `test/`: tests, run by Node itself

## What to keep true

- Originals are never edited or overwritten, and deleting always goes through the system trash.
- Nothing is sent over the internet.
- A mark must never end up on a different photo.
- What tells people apart is only saved in events where the user turned it on, and deleting it leaves nothing behind.
- A change to how files or marks are handled comes with a test.

## Releases

Raise `version` in `package.json`, run `npm install --package-lock-only`, commit, then push a tag with the same number, such as `v1.3.0`. GitHub builds the installer into a draft release to check and publish. When a bundled library changes version, update `THIRD-PARTY-NOTICES.md` too.

By contributing, you agree that your work is released under the [MIT license](LICENSE).

## How people are told apart

`SAME` in `src/grouping.js` is how alike two groups of faces must be to be one person. It was chosen with two public sets of labelled photos, which are not part of this repository: the Gallagher Collection Person Dataset (a family album, 589 photos) and 1,513 photos of Labeled Faces in the Wild.

| `SAME` | Family: with the wrong person | Family: share of a person's faces in one group | Labeled Faces: with the wrong person |
|---|---|---|---|
| 0.35 | 12 of 854 | 99% | 66 of 1,320 |
| **0.40** | 6 of 851 | 98% | 9 of 1,226 |
| 0.45 | 6 of 846 | 96% | 1 of 1,208 |
| 0.50 | 5 of 838 | 94% | 1 of 1,196 |

If you change the model or the way faces are cut out, measure again and change `PRINTS` in `src/people.js`.
