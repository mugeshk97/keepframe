# Third-party notices

Keepframe's own code is under the MIT license (see `LICENSE`). The installer also contains the software below, unmodified, each under its own license. The license files named below are in the installed app, under `/opt/Keepframe/resources/app/node_modules/` unless another place is given.

## Software under the LGPL or GPL

You may replace these parts with your own versions: the app is installed as ordinary files, not in an archive.

| Software | Used for | License | Source code |
|---|---|---|---|
| libheif-js 1.23.7, which contains libheif and the libde265 decoder | Reading HEIC photos | LGPL-3.0 (`libheif-js/LICENSE`) | [libheif 1.23.7](https://github.com/strukturag/libheif/releases/tag/v1.23.7), [libde265 1.0.15](https://github.com/strukturag/libde265/releases/tag/v1.0.15), [libheif-js build](https://github.com/catdad-experiments/libheif-js) |
| @img/sharp-wasm32 0.35.6, which contains libvips 8.18.8, GLib, libexif, libheif and others | Thumbnails and image conversion | Apache-2.0 (`@img/sharp-wasm32/LICENSE`), and LGPL-3.0 for those four libraries. The others are listed below, and all versions in `@img/sharp-wasm32/versions.json` | [sharp 0.35.6, with its build files](https://github.com/lovell/sharp/tree/v0.35.6/npm/wasm32), [libvips 8.18.8](https://github.com/libvips/libvips/releases/tag/v8.18.8), [wasm-vips](https://github.com/kleisauke/wasm-vips) |
| ExifTool 13.69 by Phil Harvey, in exiftool-vendored.pl | Reading dates, cameras and other metadata | Copyright Phil Harvey. The same terms as Perl: Artistic License or GPL (`exiftool-vendored.pl/bin/README`) | Included as readable source in `exiftool-vendored.pl/bin`; also at [exiftool.org](https://exiftool.org) |

The text of the LGPL-3.0 is in `libheif-js/LICENSE`, and that of the GPL-3.0, which it builds on, in `libheif-js/libheif-wasm/LICENSE`. On Debian and Ubuntu, the GPL, LGPL and Artistic License are also in `/usr/share/common-licenses/`.

## Libraries inside @img/sharp-wasm32

As listed by its author. The LGPLv3 is used through the "any later version" clause of the LGPLv2 or LGPLv2.1.

| Library | License |
|---|---|
| aom | BSD 2-Clause + [Alliance for Open Media Patent License 1.0](https://aomedia.org/license/patent-license/) |
| cgif | MIT License |
| emscripten | [MIT License](https://github.com/emscripten-core/emscripten/blob/main/LICENSE) |
| expat | MIT License |
| glib | LGPLv3 |
| highway | BSD 3-Clause |
| lcms | MIT License |
| libexif | LGPLv3 |
| libffi | MIT License |
| libheif | LGPLv3 |
| libimagequant | [BSD 2-Clause](https://github.com/lovell/libimagequant/blob/main/COPYRIGHT) |
| libnsgif | MIT License |
| libpng | [libpng License](https://github.com/pnggroup/libpng/blob/master/LICENSE) |
| libtiff | [libtiff License](https://gitlab.com/libtiff/libtiff/blob/master/LICENSE.md) (BSD-like) |
| libultrahdr | MIT License |
| libvips | LGPLv3 |
| libwebp | New BSD License |
| mozjpeg | [zlib License, IJG License, BSD 3-Clause](https://github.com/mozilla/mozjpeg/blob/master/LICENSE.md) |
| resvg | MIT License |
| zlib-ng | [zlib License](https://github.com/zlib-ng/zlib-ng/blob/develop/LICENSE.md) |

## Other software

The license of each package below is in its own folder, except where noted.

| Software | License |
|---|---|
| Electron | MIT (`LICENSE.electron.txt` in the app's folder) |
| Chromium and the libraries in it, including its FFmpeg library | Various, listed in `LICENSES.chromium.html` in the app's folder |
| sharp, detect-libc | Apache-2.0 |
| @litertjs/core 2.6.0 and @litertjs/wasm-utils by Google, which contain the LiteRT engine | Apache-2.0 (text in `src/model/LICENSE`). XNNPACK, Eigen and other libraries inside it are under BSD, MIT, MPL-2.0 and similar licenses, listed in `src/model/ENGINE-NOTICES.txt` |
| MobileNet V3 small, the image embedding model published by Google for MediaPipe (`src/model/mobilenet_v3_small.tflite`) | Apache-2.0, as stated in the file itself (text in `src/model/LICENSE`) |
| BlazeFace (`src/model/face_near.tflite`, `face_far.tflite`), Face Mesh V2 (`face_landmarks.tflite`) and Blendshape V2 (`face_blendshapes.tflite`), the face models published by Google for MediaPipe, unchanged | Apache-2.0, as stated in their model cards (text in `src/model/LICENSE`) |
| SFace by Yaoyao Zhong and others, the face recognition model published in OpenCV Zoo (`src/model/face_identity.tflite`). Changed: converted from ONNX to the TensorFlow Lite format with 8-bit weights, by `scripts/convert-sface.py` | Apache-2.0 (text in `src/model/LICENSE`) |
| The steps around these models in `src/faces.js`, which follow MediaPipe by The MediaPipe Authors | Apache-2.0 (text in `src/model/LICENSE`) |
| exiftool-vendored, batch-cluster, luxon, he, @img/colour, @emnapi/runtime, @types/luxon | MIT |
| @photostructure/tz-lookup | CC0-1.0 |
| semver | ISC |
| tslib | 0BSD |

## Not included

Videos are handled by the `ffmpeg` program from your Linux distribution. It is installed separately and is not part of Keepframe.

The letters in the logo are outlines drawn from the Ubuntu Sans typeface.
