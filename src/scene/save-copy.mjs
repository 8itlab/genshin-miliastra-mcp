import fs from 'node:fs';
import path from 'node:path';
import {fail} from '../adapter.mjs';

export function assertIsolatedSaveWorkspace(workspace) {
  if (typeof workspace !== 'string' || !workspace) fail('INVALID_WORKSPACE', 'A workspace directory is required.');
  const directory = fs.realpathSync(workspace);
  if (directory.split(path.sep).some(part => /^(beyondlocal|beyond_local_save_level)$/i.test(part))) {
    fail('INVALID_WORKSPACE', 'Use a workspace outside the official editor save directories.');
  }
  return directory;
}

function isolatedSaveDirectory(workspace) {
  let directory = assertIsolatedSaveWorkspace(workspace);
  for (const folder of ['scenes', 'saves']) {
    directory = path.join(directory, folder);
    try {
      fs.mkdirSync(directory);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    if (!fs.lstatSync(directory).isDirectory()) {
      fail('INVALID_WORKSPACE', 'The GIL output directory must be a real workspace directory.', {directory});
    }
  }
  return directory;
}

// A successful link may be followed by a crash or a retry before staging is removed.
function reusePublishedCopy(directory, stagingPrefix, output, bytes) {
  const statOptions = {bigint: true, throwIfNoEntry: false};
  const existing = fs.lstatSync(output, statOptions);
  if (!existing?.isFile() || existing.nlink > 2n || !fs.readFileSync(output).equals(bytes)) return false;
  const sameFile = stat => stat?.isFile() && stat.dev === existing.dev && stat.ino === existing.ino;
  if (existing.nlink === 2n) {
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
      if (!entry.isDirectory() || !entry.name.startsWith(stagingPrefix)) continue;
      const staging = path.join(directory, entry.name);
      const candidate = path.join(staging, 'candidate.gil');
      if (!sameFile(fs.lstatSync(candidate, statOptions))) continue;
      // The second link is our staged copy, rather than an alias elsewhere.
      fs.rmSync(candidate, {force: true});
      try {
        fs.rmdirSync(staging);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      break;
    }
  }
  const current = fs.lstatSync(output, statOptions);
  return sameFile(current) && current.nlink === 1n;
}

export function publishVerifiedSaveCopy({workspace, outputName, bytes, outputSha256, basename, errorPrefix, verify}) {
  const stagingPrefix = `.${basename}-`;
  let staging;
  try {
    const directory = isolatedSaveDirectory(workspace);
    const output = path.join(directory, `${outputName ?? `${basename}-${outputSha256.slice(0, 24)}`}.gil`);
    staging = fs.mkdtempSync(path.join(directory, stagingPrefix));
    const staged = path.join(staging, 'candidate.gil');
    fs.writeFileSync(staged, bytes, {flag: 'wx'});
    const readback = verify(output, fs.readFileSync(staged));
    try {
      fs.linkSync(staged, output);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (!reusePublishedCopy(directory, stagingPrefix, output, bytes)) {
        fail(`${errorPrefix}_OUTPUT_CONFLICT`, 'A different file already occupies the output path.', {mapPath: output});
      }
    }
    return readback;
  } catch (error) {
    if (error.details) throw error;
    fail(`${errorPrefix}_OUTPUT_FAILED`, 'The verified GIL could not be published in the workspace.', {cause: error.code});
  } finally {
    if (staging) fs.rmSync(staging, {recursive: true, force: true});
  }
}
