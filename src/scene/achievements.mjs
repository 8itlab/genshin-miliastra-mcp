import fs from 'node:fs';
import path from 'node:path';
import {fail, sha} from '../adapter.mjs';
import {container, fields} from './wire.mjs';

const achievementPath = 'f25.f3';
const officialGuide = 'https://act.mihoyo.com/ys/ugc/tutorial/detail/mh65jrr2yj3i';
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
