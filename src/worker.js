'use strict';
const jobs = { ...require('./render'), people: require('./grouping').people };

process.on('message', async (job) => {
  let error, result;
  try { result = await jobs[job.task || 'render'](job); } catch (err) { error = err.message || 'Decoding failed'; }
  process.send({ error, result });
});
// Killed outright because WebAssembly sharp throws during a normal exit.
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
