import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import {fail, sha} from '../adapter.mjs';
import {inspectAchievementBytes} from './achievements.mjs';
import {publishVerifiedSaveCopy} from './save-copy.mjs';
import {container, fields, replace, wrap} from './wire.mjs';

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const input = z.object({mapPath: z.string().min(1), sha256}).strict();
export const issuedAchievementTransferSchema = z.object({
  mapPath: z.string().min(1),
  sourceSha256: sha256,
  levelIdentity: z.string().regex(/^[1-9]\d*$/),
  witnessBefore: input,
  witnessAfter: input,
  serials: z.array(z.number().int().min(2).safe()).min(1).refine(values => new Set(values).size === values.length),
  testCopyConfirmed: z.literal(true),
  outputName: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/).optional(),
}).strict();

const editor = 'CNRELWin7.2.0';
const defaultOrdinaryName = '默认成就';
const suffixedDefaultOrdinaryName = /^默认成就_[1-9][0-9]*$/u;
const single = (parts, id, wire) => {
  const matches = parts.filter(part => part.id === id);
  return matches.length === 1 && matches[0].wire === wire ? matches[0] : null;
};
const without = (parts, ...ids) => Buffer.concat(parts.filter(part => !ids.includes(part.id)).map(part => part.raw));
const recordBytes = rows => Buffer.concat(rows.map(row => row.part.raw));
const sameLayout = (left, right) => left.length === right.length && left.every((part, index) =>
  part.id === right[index].id && part.wire === right[index].wire);

function readSave(bytes, mapPath, levelIdentity) {
  const state = inspectAchievementBytes(mapPath, bytes);
  if (state.levelIdentity !== levelIdentity) {
    fail('ISSUED_ACHIEVEMENT_IDENTITY_MISMATCH', 'Every input must have the supplied embedded level identity.', {mapPath, actual: state.levelIdentity});
  }
  if (state.editorVersion !== editor) {
    fail('ISSUED_ACHIEVEMENT_VERSION_UNSUPPORTED', 'Issued record transfer requires the observed CNRELWin7.2.0 editor layout.', {mapPath, editorVersion: state.editorVersion});
  }
  if (!state.configuration) fail('ISSUED_ACHIEVEMENT_DOMAIN_UNSUPPORTED', 'Every input must already contain a readable achievement domain.', {mapPath});
  const root = container(bytes);
  const parts = fields(root);
  const peripheral = single(parts, 25, 2).data;
  const domain = single(fields(peripheral), 3, 2).data;
  const rows = fields(domain).map(part => ({part, serial: part.id === 4 ? Number(single(fields(part.data), 1, 0).value) : null}));
  const records = new Map(rows.filter(row => row.serial !== null).map(row => [row.serial, row.part]));
  return {bytes, mapPath, state, root, parts, peripheral, domain, rows, records};
}

function readInput({mapPath, sha256: expectedSha}, levelIdentity) {
  const file = path.resolve(mapPath);
  if (path.extname(file).toLowerCase() !== '.gil') fail('INVALID_MAP_PATH', 'Expected a readable .gil save.', {mapPath});
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    fail('INVALID_MAP_PATH', 'Expected a readable .gil save.', {mapPath: file});
  }
  if (sha(bytes) !== expectedSha) fail('ISSUED_ACHIEVEMENT_HASH_MISMATCH', 'Input SHA-256 does not match the supplied hash.', {mapPath: file});
  return readSave(bytes, file, levelIdentity);
}

function observedF46(part) {
  if (!part) return null;
  try {
    const rows = fields(part.data);
    if (rows.length !== 5 || rows.some(row => row.id !== 1 || row.wire !== 2)) return null;
    const pairs = rows.map(row => fields(row.data));
    if (pairs.some(pair => pair.length !== 2 || pair.some((item, index) => item.id !== index + 1 || item.wire !== 0))) return null;
    return {rows, first: pairs[0].map(item => item.value)};
  } catch {
    return null;
  }
}

function matchesDefaultOrdinaryName(name, precedingOrdinary) {
  if (name.equals(Buffer.from(defaultOrdinaryName))) return true;
  const occupiedDefaults = new Set(precedingOrdinary.map(record => record.name)
    .filter(earlier => earlier === defaultOrdinaryName || suffixedDefaultOrdinaryName.test(earlier)));
  if (!occupiedDefaults.has(defaultOrdinaryName)) return false;
  for (let suffix = 1; suffix < occupiedDefaults.size; suffix++) {
    if (!occupiedDefaults.has(`${defaultOrdinaryName}_${suffix}`)) return false;
  }
  return name.equals(Buffer.from(`${defaultOrdinaryName}_${occupiedDefaults.size}`));
}

function singleAppend(before, after) {
  const unsupported = reason => fail('ISSUED_ACHIEVEMENT_WITNESS_UNSUPPORTED', reason, {witnessBefore: before.mapPath, witnessAfter: after.mapPath});
  const priorPeripheral = fields(before.peripheral);
  const nextPeripheral = fields(after.peripheral);
  if (!sameLayout(before.parts, after.parts) || !sameLayout(priorPeripheral, nextPeripheral) ||
      !without(before.parts, 25, 46).equals(without(after.parts, 25, 46)) ||
      !without(priorPeripheral, 3).equals(without(nextPeripheral, 3))) {
    unsupported('Witnesses must retain every other root and peripheral field.');
  }
  const b46 = observedF46(single(before.parts, 46, 2));
  const a46 = observedF46(single(after.parts, 46, 2));
  if (!b46 || !a46 || b46.first.every((value, index) => value === a46.first[index]) ||
      b46.rows.slice(1).some((part, index) => !part.raw.equals(a46.rows[index + 1].raw))) {
    unsupported('Witness f46 must have five observed pairs and differ only in the first pair.');
  }
  const metadata = single(before.parts, 21, 2);
  const title = single(before.parts, 2, 2);
  const settings = before.rows.filter(row => row.serial === null).map(row => row.part);
  const establishedShell = settings.length === 4 && [2, 3, 5, 6].every((id, index) => settings[index].id === id) &&
    settings[1].wire === 2 && settings[1].data.length > 0 && [0, 2, 3].every(index => settings[index].wire === 0 && settings[index].value === 1n);
  const contiguous = before.rows.slice(2, -2).every(row => row.serial !== null) && before.rows.length === before.records.size + 4;
  if (!metadata || !title?.data.length || !establishedShell || !contiguous || before.records.size === 0) {
    unsupported('Witness must start with the observed nonempty achievement settings and registration context.');
  }
  const additions = after.rows.filter(row => row.serial !== null && !before.records.has(row.serial));
  if (additions.length !== 1 || after.rows.indexOf(additions[0]) !== before.rows.length - 2 ||
      !recordBytes(after.rows.filter(row => row !== additions[0])).equals(before.domain)) {
    unsupported('Witness must append one native ordinal and retain the complete earlier achievement domain.');
  }
  const item = additions[0];
  const record = fields(item.part.data);
  if (item.serial < 2 || record.length !== 3 || record[0].id !== 1 || record[0].wire !== 0 ||
      record[1].id !== 2 || record[1].wire !== 2 || !matchesDefaultOrdinaryName(record[1].data, before.state.configuration.ordinary) ||
      record[2].id !== 6 || record[2].wire !== 0 || record[2].value !== 10n) {
    unsupported('The appended ordinal does not match the observed default CN 7.2 record layout.');
  }
  return {...item, name: record[1].data.toString('utf8')};
}

function planTransfer(target, before, after, issued) {
  if (!single(target.parts, 2, 2)?.raw.equals(single(before.parts, 2, 2).raw)) {
    fail('ISSUED_ACHIEVEMENT_IDENTITY_MISMATCH', 'Target must retain the witnessed level title.', {mapPath: target.mapPath});
  }
  if (!without(fields(target.domain), 4).equals(without(fields(before.domain), 4))) {
    fail('ISSUED_ACHIEVEMENT_TARGET_UNSUPPORTED', 'Target agreement is required for all non-ordinary achievement fields.');
  }
  for (const [serial, record] of target.records) {
    const known = after.records.get(serial);
    if (known && !known.raw.equals(record.raw)) fail('ISSUED_ACHIEVEMENT_SERIAL_CONFLICT', 'One native serial has different contents in the target and witness.', {serial});
  }
  if (issued.name !== defaultOrdinaryName &&
      target.state.configuration.ordinary.some(record => record.serial !== issued.serial && record.name === issued.name)) {
    fail('ISSUED_ACHIEVEMENT_TARGET_UNSUPPORTED', 'The witnessed default name is already in use by a different target ordinal.');
  }
  const present = target.records.has(issued.serial);
  const projected = target.rows.filter(row => row.serial === null || after.records.has(row.serial));
  const expected = present ? after.domain : before.domain;
  if (!recordBytes(projected).equals(expected) ||
      !single(target.parts, 21, 2)?.raw.equals(single(before.parts, 21, 2).raw) ||
      ![before, after].some(witness => single(target.parts, 46, 2)?.raw.equals(single(witness.parts, 46, 2).raw))) {
    fail('ISSUED_ACHIEVEMENT_TARGET_UNSUPPORTED', 'Target does not retain the witnessed ordinary records, ordering or f21/f46 context.');
  }
  if (present) return {present, bytes: target.bytes};
  const lastEarlier = projected[projected.length - 3];
  const insertAt = target.rows.indexOf(lastEarlier) + 1;
  const domain = recordBytes([...target.rows.slice(0, insertAt), issued, ...target.rows.slice(insertAt)]);
  return {present, bytes: wrap(target.bytes, replace(target.root, 25, 2, replace(target.peripheral, 3, 2, domain)))};
}

export function copyIssuedAchievements(args, workspace) {
  const parsed = issuedAchievementTransferSchema.safeParse(args);
  if (!parsed.success) fail('INVALID_ISSUED_ACHIEVEMENT_TRANSFER', 'Invalid issued ordinary achievement transfer request.', {issues: parsed.error.issues});
  const {mapPath, sourceSha256, levelIdentity, witnessBefore, witnessAfter, serials, outputName} = parsed.data;
  const target = readInput({mapPath, sha256: sourceSha256}, levelIdentity);
  const before = readInput(witnessBefore, levelIdentity);
  const after = readInput(witnessAfter, levelIdentity);
  const issued = singleAppend(before, after);
  if (serials.length !== 1 || serials[0] !== issued.serial) {
    fail('ISSUED_ACHIEVEMENT_UNPROVEN_SERIAL', 'Request only the one newly evidenced native serial.', {witnessedSerial: issued.serial});
  }
  const {present, bytes} = planTransfer(target, before, after, issued);
  const outputSha256 = sha(bytes);
  const record = {serial: issued.serial, rawSha256: sha(issued.part.raw)};
  return publishVerifiedSaveCopy({workspace, outputName, bytes, outputSha256, basename: 'issued-achievement', errorPrefix: 'ISSUED_ACHIEVEMENT',
    verify(output, readBytes) {
      const outputStat = fs.statSync(output, {bigint: true, throwIfNoEntry: false});
      const outputRealPath = outputStat && fs.realpathSync.native(output);
      for (const save of [target, before, after]) {
        if (outputStat) {
          const inputStat = fs.statSync(save.mapPath, {bigint: true});
          if (fs.realpathSync.native(save.mapPath) === outputRealPath ||
              (inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino)) {
            fail('ISSUED_ACHIEVEMENT_OUTPUT_CONFLICT', 'The GIL output must be a separate file from the target and both witnesses.', {mapPath: output});
          }
        }
      }
      const result = readSave(readBytes, output, levelIdentity);
      const existing = result.rows.filter(row => present || row.serial !== issued.serial);
      if (!bytes.equals(readBytes) || !without(result.parts, 25).equals(without(target.parts, 25)) ||
          !without(fields(result.peripheral), 3).equals(without(fields(target.peripheral), 3)) ||
          !recordBytes(existing).equals(target.domain) || !result.records.get(issued.serial)?.raw.equals(issued.part.raw)) {
        fail('ISSUED_ACHIEVEMENT_VERIFY_FAILED', 'Readback could not verify the issued ordinal and unchanged target fields.');
      }
      for (const save of [target, before, after]) {
        if (sha(fs.readFileSync(save.mapPath)) !== save.state.sourceSha256) {
          fail('ISSUED_ACHIEVEMENT_HASH_MISMATCH', 'An input changed before the copy was published.', {mapPath: save.mapPath});
        }
      }
      return {mapPath: output, sourceSha256, outputSha256, levelIdentity, editorVersion: editor,
        copied: present ? [] : [record], identical: present ? [record] : [], configuration: result.state.configuration,
        verification: {scope: 'offline-gil-witness-transfer', schemaVersion: 1, witnessBeforeSha256: before.state.sourceSha256,
          witnessAfterSha256: after.state.sourceSha256, changedRootFields: present ? [] : [25],
          witnessOrigin: 'caller-supplied', officialImport: 'unknown', platformSerialAllocation: 'unknown'}};
    }});
}
