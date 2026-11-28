import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {fail, sha} from '../adapter.mjs';
import {container, field, fields, one, replace, wrap} from './wire.mjs';

const achievementPath = 'f25.f3';
const officialGuide = 'https://act.mihoyo.com/ys/ugc/tutorial/detail/mh65jrr2yj3i';
const observedEditorVersions = ['CNRELWin7.1.0', 'CNRELWin7.2.0'];
const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

function unsupported(fieldPath, message) {
  fail('ACHIEVEMENT_LAYOUT_UNSUPPORTED', message, {fieldPath});
}

function messageFields(data, fieldPath) {
  try {
    return fields(data);
  } catch {
    unsupported(fieldPath, 'Achievement configuration contains an invalid protobuf message.');
  }
}

function optionalField(parts, id, wire, prefix) {
  const matches = parts.filter(part => part.id === id);
  if (matches.length > 1 || matches.some(part => part.wire !== wire)) {
    unsupported(`${prefix}f${id}`, 'Expected a single field with the observed wire type.');
  }
  return matches[0];
}

function asText(part, fieldPath) {
  if (!part) return null;
  try {
    return utf8.decode(part.data);
  } catch {
    unsupported(fieldPath, 'Expected valid UTF-8 text.');
  }
}

function asInteger(part, fieldPath) {
  if (!part) return null;
  if (part.value > BigInt(Number.MAX_SAFE_INTEGER)) {
    unsupported(fieldPath, 'Expected an integer representable in a tool result.');
  }
  return Number(part.value);
}

function readMap(mapPath) {
  if (typeof mapPath !== 'string' || path.extname(mapPath).toLowerCase() !== '.gil') {
    fail('INVALID_MAP_PATH', 'mapPath must be an existing .gil save.', {mapPath});
  }
  const file = path.resolve(mapPath);
  try {
    if (fs.statSync(file).isFile()) return {file, bytes: fs.readFileSync(file)};
  } catch {
    // Expose the same structured path error for unreadable and missing files.
  }
  fail('INVALID_MAP_PATH', 'mapPath must be a readable .gil file.', {mapPath: file});
}

function readAchievementConfiguration(parts) {
  const enabled = asInteger(optionalField(parts, 2, 0, `${achievementPath}.`), `${achievementPath}.f2`);
  if (enabled !== null && enabled !== 0 && enabled !== 1) {
    unsupported(`${achievementPath}.f2`, 'Expected an achievement switch encoded as a boolean.');
  }
  const ultimateName = asText(optionalField(parts, 3, 2, `${achievementPath}.`), `${achievementPath}.f3`);
  const unknownFieldPaths = new Set(parts.filter(part => ![2, 3, 4].includes(part.id)).map(part => `${achievementPath}.f${part.id}`));
  const seenSerials = new Set();
  const ordinary = parts.filter(part => part.id === 4).map((part, index) => {
    const entryPath = `${achievementPath}.f4[${index}]`;
    if (part.wire !== 2) unsupported(entryPath, 'Expected an ordinary achievement record.');
    const entry = messageFields(part.data, entryPath);
    const serial = asInteger(optionalField(entry, 1, 0, `${entryPath}.`), `${entryPath}.f1`);
    if (serial === null || serial === 0 || seenSerials.has(serial)) {
      unsupported(`${entryPath}.f1`, 'Expected a unique positive native achievement serial.');
    }
    seenSerials.add(serial);
    const name = asText(optionalField(entry, 2, 2, `${entryPath}.`), `${entryPath}.f2`);
    const rarityCode = asInteger(optionalField(entry, 3, 0, `${entryPath}.`), `${entryPath}.f3`);
    const threshold = asInteger(optionalField(entry, 6, 0, `${entryPath}.`), `${entryPath}.f6`);
    for (const field of entry) {
      if (![1, 2, 3, 6].includes(field.id)) unknownFieldPaths.add(`${entryPath}.f${field.id}`);
    }
    return {serial, name, rarity: rarityCode === 1 ? 'gold' : null, rarityCode, threshold, description: null};
  });
  return {
    configuration: {
      enabled: enabled === null ? null : enabled === 1,
      allowRoomSettlement: null,
      ordinary,
      ultimate: ultimateName === null ? null : {name: ultimateName, serial: null, icon: null},
    },
    unknownFieldPaths: [...unknownFieldPaths],
  };
}

function inspectBytes(file, bytes) {
  let payload;
  try {
    payload = container(bytes);
    // The shared container reader accepts assets as well as level saves.
    if (bytes.readUInt32BE(12) !== 2) throw new Error('Unexpected GIL container kind');
  } catch {
    fail('INVALID_GIL', 'mapPath is not a supported GIL container.', {mapPath: file});
  }
  const root = fields(payload);
  const levelId = optionalField(root, 1, 0, '')?.value;
  const version = optionalField(root, 29, 2, '');
  const editorVersion = version ? asText(optionalField(messageFields(version.data, 'f29'), 1, 2, 'f29.'), 'f29.f1') : null;
  const peripheral = optionalField(root, 25, 2, '');
  const domain = peripheral && optionalField(messageFields(peripheral.data, 'f25'), 3, 2, 'f25.');
  const decoded = domain ? readAchievementConfiguration(messageFields(domain.data, achievementPath)) : null;
  return {
    mapPath: file,
    sourceSha256: sha(bytes),
    levelIdentity: levelId > 0n ? levelId.toString() : null,
    editorVersion,
    configuration: decoded?.configuration ?? null,
    verification: {
      scope: 'offline-gil',
      status: decoded ? 'sample-backed-fields' : 'domain-absent',
      protobufPath: achievementPath,
      schemaVersion: 1,
      officialGuide,
      unknownFieldPaths: decoded?.unknownFieldPaths ?? [],
    },
  };
}

// Cross-checked against the official screenshot and teaching GIL. Unresolved fields stay null.
export function inspectAchievements({mapPath}) {
  const {file, bytes} = readMap(mapPath);
  return inspectBytes(file, bytes);
}

const stableKey = z.string().min(1).max(100).regex(/^\S+$/u);
const definitionSchema = z.object({
  key: stableKey,
  // Trial bounds. The editor's full supported range still needs its own evidence.
  name: z.string().min(1).max(20).refine(value => value.trim() && value.isWellFormed() && !/[\p{Cc}]/u.test(value)).optional(),
  threshold: z.number().int().min(1).max(10).optional(),
}).strict();

export const achievementApplySchema = z.object({
  mapPath: z.string().min(1),
  testCopyConfirmed: z.literal(true),
  mapping: z.object({
    sourceSha256: z.string().regex(/^[0-9a-f]{64}$/),
    levelIdentity: z.string().regex(/^[1-9]\d*$/),
    configVersion: stableKey,
    serials: z.array(z.object({key: stableKey, serial: z.number().int().positive().safe()}).strict()).min(1),
  }).strict(),
  definitions: z.array(definitionSchema).min(1),
  outputName: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/).optional(),
}).strict();

function planUpdates(ordinary, bindings, definitions) {
  const native = new Map(ordinary.map(record => [record.serial, record]));
  const bindingByKey = new Map();
  const boundSerials = new Set();
  for (const {key, serial} of bindings) {
    if (bindingByKey.has(key) || boundSerials.has(serial) || !native.has(serial)) {
      fail('ACHIEVEMENT_BINDING_REQUIRED', 'Each business key must bind to a different native serial present in this GIL.', {key, serial});
    }
    bindingByKey.set(key, serial);
    boundSerials.add(serial);
  }
  const updates = new Map();
  for (const {key, name, threshold} of definitions) {
    const serial = bindingByKey.get(key);
    if (serial === undefined || updates.has(serial)) {
      fail('ACHIEVEMENT_BINDING_REQUIRED', 'Each update requires a unique business key with a native serial binding.', {key});
    }
    if (name === undefined && threshold === undefined) {
      fail('INVALID_ACHIEVEMENT_CONFIG', 'Each update needs a name or threshold.', {key});
    }
    const prior = native.get(serial);
    const update = {};
    for (const [property, value] of Object.entries({name, threshold})) {
      if (value === undefined || value === prior[property]) continue;
      if (prior[property] === null) {
        fail('ACHIEVEMENT_LAYOUT_UNSUPPORTED', 'An offline update can only replace an existing observed field.', {key, serial, property});
      }
      update[property] = value;
    }
    updates.set(serial, {key, serial, update});
  }
  return updates;
}

function updateBytes(seed, updates) {
  const payload = container(seed);
  const peripheral = one(payload, 25);
  const domain = one(peripheral, 3);
  const ordinary = fields(domain).map(part => {
    if (part.id !== 4) return part.raw;
    const update = updates.get(Number(one(part.data, 1, 0)))?.update;
    if (!update || !Object.keys(update).length) return part.raw;
    let data = part.data;
    if (update.name !== undefined) data = replace(data, 2, 2, Buffer.from(update.name, 'utf8'));
    if (update.threshold !== undefined) data = replace(data, 6, 0, update.threshold);
    return field(4, 2, data);
  });
  return wrap(seed, replace(payload, 25, 2, replace(peripheral, 3, 2, Buffer.concat(ordinary))));
}

function isolatedSaveDirectory(workspace) {
  if (typeof workspace !== 'string' || !workspace) fail('INVALID_WORKSPACE', 'A workspace directory is required.');
  let directory = fs.realpathSync(workspace);
  if (directory.split(path.sep).some(part => /^(beyondlocal|beyond_local_save_level)$/i.test(part))) {
    fail('INVALID_WORKSPACE', 'Use a workspace outside the official editor save directories.');
  }
  for (const folder of ['scenes', 'saves']) {
    directory = path.join(directory, folder);
    try {
      fs.mkdirSync(directory);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    if (!fs.lstatSync(directory).isDirectory()) {
      fail('INVALID_WORKSPACE', 'The achievements output directory must be a real workspace directory.', {directory});
    }
  }
  return directory;
}

// A successful exclusive link may be followed by a crash or a concurrent retry before staging is removed.
function reusePublishedCopy(directory, output, bytes) {
  const statOptions = {bigint: true, throwIfNoEntry: false};
  const existing = fs.lstatSync(output, statOptions);
  if (!existing?.isFile() || existing.nlink > 2n || !fs.readFileSync(output).equals(bytes)) return false;
  const sameFile = stat => stat?.isFile() && stat.dev === existing.dev && stat.ino === existing.ino;
  if (existing.nlink === 2n) {
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
      if (!entry.isDirectory() || !entry.name.startsWith('.achievements-')) continue;
      const staging = path.join(directory, entry.name);
      const candidate = path.join(staging, 'candidate.gil');
      if (!sameFile(fs.lstatSync(candidate, statOptions))) continue;
      // The second link is our prepared file in this workspace, rather than an alias outside it.
      fs.rmSync(candidate, {force: true});
      try {
        fs.rmdirSync(staging);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      break;
    }
  }
  // A different process may have completed the staging cleanup while we looked for the link.
  const current = fs.lstatSync(output, statOptions);
  return sameFile(current) && current.nlink === 1n;
}

function saveVerifiedCopy(workspace, outputName, bytes, outputSha, expected) {
  let staging;
  try {
    const directory = isolatedSaveDirectory(workspace);
    const output = path.join(directory, `${outputName ?? `achievements-${outputSha.slice(0, 24)}`}.gil`);
    staging = fs.mkdtempSync(path.join(directory, '.achievements-'));
    const staged = path.join(staging, 'candidate.gil');
    fs.writeFileSync(staged, bytes, {flag: 'wx'});
    const readback = inspectBytes(output, fs.readFileSync(staged));
    if (readback.sourceSha256 !== outputSha || readback.levelIdentity !== expected.levelIdentity ||
        !isDeepStrictEqual(readback.configuration, expected.configuration)) {
      fail('ACHIEVEMENT_READBACK_MISMATCH', 'The staged GIL does not match the expected configuration.');
    }
    try {
      // Atomically publish the fully verified file and refuse to overwrite an existing output.
      fs.linkSync(staged, output);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (!reusePublishedCopy(directory, output, bytes)) {
        fail('ACHIEVEMENT_OUTPUT_CONFLICT', 'A different file already occupies the output path.', {mapPath: output});
      }
    }
    return readback;
  } catch (error) {
    if (error.details) throw error;
    fail('ACHIEVEMENT_OUTPUT_FAILED', 'The verified GIL could not be published in the workspace.', {cause: error.code});
  } finally {
    if (staging) fs.rmSync(staging, {recursive: true, force: true});
  }
}

// Restricted offline update of fields already present on registered ordinary records. The caller owns the manifest.
export function applyAchievements(args, workspace) {
  const parsed = achievementApplySchema.safeParse(args);
  if (!parsed.success) fail('INVALID_ACHIEVEMENT_CONFIG', 'Invalid offline achievement update.', {issues: parsed.error.issues});
  const {mapPath, mapping, definitions, outputName} = parsed.data;
  const {file, bytes} = readMap(mapPath);
  const before = inspectBytes(file, bytes);
  if (before.sourceSha256 !== mapping.sourceSha256) {
    fail('ACHIEVEMENT_SOURCE_CHANGED', 'The mapping was established on a different GIL revision.', {sourceSha256: before.sourceSha256});
  }
  if (before.levelIdentity !== mapping.levelIdentity) {
    fail('ACHIEVEMENT_LEVEL_MISMATCH', 'The mapping level identity does not match the embedded GIL level identity.', {levelIdentity: before.levelIdentity});
  }
  if (!before.configuration || !observedEditorVersions.includes(before.editorVersion)) {
    fail('ACHIEVEMENT_LAYOUT_UNSUPPORTED', 'Offline updates require an existing achievement domain in an observed editor layout.', {
      editorVersion: before.editorVersion,
      observedEditorVersions,
    });
  }
  const updates = planUpdates(before.configuration.ordinary, mapping.serials, definitions);
  const changes = [...updates.values()].map(({key, serial, update}) => ({key, serial, fields: Object.keys(update)})).filter(change => change.fields.length);
  const candidate = changes.length ? updateBytes(bytes, updates) : bytes;
  const outputSha256 = sha(candidate);
  const expected = {
    levelIdentity: before.levelIdentity,
    configuration: {
      ...before.configuration,
      ordinary: before.configuration.ordinary.map(record => ({...record, ...updates.get(record.serial)?.update})),
    },
  };
  const result = saveVerifiedCopy(workspace, outputName, candidate, outputSha256, expected);
  return {
    mapPath: result.mapPath,
    source: before.mapPath,
    sourceSha256: before.sourceSha256,
    outputSha256,
    mapping: {...mapping, sourceSha256: outputSha256},
    changes,
    configuration: result.configuration,
    verification: {...result.verification, status: 'static-readback-verified', runId: randomUUID(), runtime: 'unknown'},
  };
}
