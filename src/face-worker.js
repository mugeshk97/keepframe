'use strict';
// Finds faces and judges them, in a process of its own and without a connection.
const { loadModel, serve, sharp } = require('./litert');
const { Faces } = require('./faces');

const LONG = 4096; // enough to tell a sharp face from a soft one, without filling the memory

async function find(faces, file, who) {
  const { data, info } = await sharp(file, { failOn: 'none' }).autoOrient().toColourspace('srgb').flatten({ background: '#777' })
    .resize(LONG, LONG, { fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  return faces.judge({ data, width: info.width, height: info.height }, who);
}

serve(Faces.load(loadModel, process.argv[2]), find);
