import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {fail, sha} from '../adapter.mjs';
import {inspectSaveConfigBytes} from './save-config.mjs';
import {container, fields, one, replace} from './wire.mjs';

const source = z.object({mapPath: z.string().min(1), sourceSha256: z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const compareNativeSaveUpgradeSchema = z.object({
  previous: source, candidate: source, levelIdentity: z.string().regex(/^[1-9]\d*$/),
}).strict();
const guide = 'https://act.mihoyo.com/ys/ugc/tutorial/detail/mhzcw29qjjma';
const utf8 = new TextDecoder('utf-8', {fatal: true});
const empty = Buffer.alloc(0);
const raw = parts => Buffer.concat(parts.map(part => part.raw));
const matches = (body, tag) => fields(body).filter(part => part.id === tag);
const child = (body, tag) => matches(body, tag).length ? one(body, tag) : empty;
const messages = (body, tag) => matches(body, tag).map(part => {
  if (part.wire !== 2) throw new Error(`Unexpected wire type in field ${tag}.`);
  return part.data;
});
const n = (body, tag) => Number(one(body, tag, 0));
const layout = body => fields(body).map(part => `${part.id}:${part.wire}`).join(' ');
const verify = (condition, reason) => { if (!condition) throw new Error(reason); };
const title = (body, tag) => utf8.decode(one(body, tag));

function readSnapshot(input, expectedLevel, side) {
  let bytes;
  try {
    if (path.extname(input.mapPath).toLowerCase() !== '.gil' || !fs.statSync(input.mapPath).isFile()) {
      fail('INVALID_MAP_PATH', 'Expected a regular .gil level file.', {side});
    }
    bytes = fs.readFileSync(input.mapPath);
  } catch (error) {
    if (error.details) throw error;
    fail('INVALID_MAP_PATH', 'Could not read the .gil level file.', {side, cause: error.code});
  }
  const sourceSha256 = sha(bytes);
  if (sourceSha256 !== input.sourceSha256) {
    fail('NATIVE_SAVE_UPGRADE_SOURCE_CHANGED', 'The .gil revision does not match the declared snapshot.', {side, sourceSha256});
  }
  let payload, levelIdentity;
  try {
    payload = container(bytes);
    verify(bytes.readUInt32BE(12) === 2, 'Expected a level GIL container.');
    const id = one(payload, 1, 0);
    verify(id > 0n, 'Missing embedded level identity.');
    levelIdentity = id.toString();
  } catch (error) {
    fail('INVALID_GIL', 'Could not verify the .gil container and embedded level.', {side, reason: error.message});
  }
  if (levelIdentity !== expectedLevel) {
    fail('NATIVE_SAVE_UPGRADE_LEVEL_MISMATCH', 'The .gil does not match the declared same-level identity.', {side, levelIdentity});
  }
  const snapshot = {mapPath: input.mapPath, sourceSha256, levelIdentity};
  try {
    const config = inspectSaveConfigBytes(input.mapPath, bytes);
    snapshot.editorVersion = config.editorVersion;
    verify(bytes.readUInt32BE(4) === 1 && config.editorVersion === 'CNRELWin7.2.0', 'Only the observed CN 7.2 schema 1 is supported.');
    verify(config.issues.length === 0 && config.structureStatus === 'observed' && config.templateStatus !== 'unknown',
      `Unresolved native configuration: ${config.issues.map(issue => issue.code).join(', ') || config.templateStatus}.`);
    return {...snapshot, ...observe(payload, config)};
  } catch (error) {
    return {...snapshot, layoutReason: error.message};
  }
}

function observe(payload, config) {
  const library = one(payload, 10), structureRecords = new Map();
  for (const bytes of messages(library, 6)) {
    const head = one(bytes, 1);
    if (matches(head, 2).length && n(head, 2) === 2) structureRecords.set(n(head, 1), bytes);
  }
  const structures = new Map(config.structures.map(value => {
    verify(value.libraryRegistered === true && value.nodeReferenceStatus === 'observed', 'Unverified native structure registration.');
    const bytes = structureRecords.get(value.structId), mirrors = [one(bytes, 1), one(bytes, 2)];
    const members = mirrors.map(mirror => messages(mirror, 3));
    const shell = mirrors.map(mirror => raw(fields(mirror).filter(part => part.id !== 3)));
    const wrapper = raw(fields(bytes).filter(part => ![1, 2, 4].includes(part.id)));
    return [value.structId, {value, bytes, mirrors, members, shell, wrapper, roles: new Map()}];
  }));
  const roleOwners = new Map([...structures.values()].flatMap(entry =>
    Object.values(entry.value.nodeReferences).flat().map(id => [id, entry])));
  for (const record of messages(library, 2)) {
    let id;
    try { id = n(one(one(one(record, 1), 4), 1), 5); } catch { continue; }
    const owner = roleOwners.get(id);
    if (!owner) continue;
    verify(!owner.roles.has(id), 'Ambiguous native role definition.');
    owner.roles.set(id, record);
  }
  verify([...structures.values()].every(item => item.roles.size === Object.values(item.value.nodeReferences).flat().length),
    'A referenced native role definition could not be verified.');
  const registration = messages(one(payload, 6), 1).filter(tab =>
    fields(tab).some(part => part.id === 1 && part.wire === 0 && [31n, 33n].includes(part.value)));
  const registered = new Set();
  for (const tab of registration.filter(tab => n(tab, 1) === 33)) {
    for (const body of [...messages(tab, 3), ...messages(child(tab, 2), 4)]) {
      for (const row of messages(body, 5)) if (n(row, 1) === 4600) registered.add(n(row, 2));
    }
  }
  verify(registered.size === structures.size && [...registered].every(id => structures.has(id)),
    'The native structure records and registrations do not match.');
  const save = child(payload, 31), templateParts = fields(save);
  verify(templateParts.every(part => [1, 3].includes(part.id) && part.wire === 2), 'Unrecognized save library fields.');
  const previews = raw(templateParts.filter(part => part.id === 3));
  if (config.templateStatus === 'absent') return {structures, registration, previews, template: null};
  verify(config.templates.length === 1 && config.templates[0].libraryRegistered === true, 'Expected one uniquely registered template.');
  const [identity] = config.templates;
  const record = one(save, 1), descriptor = one(record, 2);
  verify(layout(record) === '1:0 2:2' && ['2:2 501:2', '1:0 2:2 501:2'].includes(layout(descriptor)),
    'Template layout or slot count is not witnessed.');
  verify(n(record, 1) === identity.templateId && title(descriptor, 501) === identity.name, 'Template identity is inconsistent.');
  const flag = matches(descriptor, 1).length ? n(descriptor, 1) : 0;
  const slot = one(descriptor, 2), length = n(slot, 3), reference = one(slot, 2);
  verify((!matches(descriptor, 1).length || flag === 1) && layout(slot) === '1:0 2:2 3:0 4:2' && n(slot, 1) === 1 &&
    title(slot, 4) === '1_chip_1' && [1, 2].includes(length), 'Slot identity or outer length is not witnessed.');
  verify(reference.length ? layout(reference) === '1:0 2:0' && n(reference, 1) === 1 : length === 1, 'Unrecognized native slot reference.');
  const structId = reference.length ? n(reference, 2) : null;
  if (structId !== null) {
    const structure = structures.get(structId)?.value;
    const roles = structure?.nodeReferencesByGraphType[20000];
    verify(structure?.libraryRegistered === true && ['assemble', 'split', 'modify'].every(role => roles?.[role]?.length === 1),
      'The active slot must name a registered structure with unique server roles.');
  }
  return {structures, registration, previews, template: {id: identity.templateId, name: identity.name,
    enabled: flag === 1, length, structId, record, descriptor, slot, reference}};
}

function reviewedScalar(bytes, member) {
  if (member.typeId !== 3 || member.defaultStatus !== 'observed') return false;
  try {
    const declaration = one(bytes, 1), value = one(bytes, 3), descriptor = one(value, 2);
    return layout(bytes) === '1:2 3:2 5:2 501:2 502:0 503:0' &&
      layout(declaration) === '1:0 2:2' && one(declaration, 2).length === 0 &&
      layout(value) === '1:0 2:2 13:2' && layout(descriptor) === '1:0 2:2' &&
      one(descriptor, 2).length === 0 && ['', '1:0'].includes(layout(one(value, 13)));
  } catch { return false; }
}

function reviewedSlotStructure(structure) {
  const [member] = structure.value.fields;
  const mirror = structure.mirrors[0];
  return structure.value.fields.length === 1 && member.default === 0 &&
    layout(structure.bytes) === '1:2 2:2 3:0 4:0 5:0' && n(structure.bytes, 5) === 1 &&
    layout(mirror) === '1:0 2:0 3:2 501:2 502:0 503:0' && n(mirror, 502) === 1 &&
    mirror.equals(structure.mirrors[1]) && reviewedScalar(structure.members[0][0], member);
}

function reviewedNewStructureRoles({nodeReferencesByGraphType: roles, nodeReferences}) {
  const observed = ['20000', '20001', '20002', '20007'];
  return isDeepStrictEqual(Object.keys(roles), observed) &&
    observed.every(graphType => roles[graphType].assemble.length === 1 && roles[graphType].split.length === 1 &&
      roles[graphType].modify.length === (graphType === '20000' ? 1 : 0)) &&
    Object.values(nodeReferences).flat().length === 9;
}

function retainsMirror(previous, candidate, memberCount) {
  let members = 0;
  return previous.equals(raw(fields(candidate).filter(part => part.id !== 3 || ++members <= memberCount)));
}

function compareMembers(previous, candidate, path, add) {
  const a = previous.value, b = candidate.value;
  if (a.internalId !== b.internalId) {
    add('STRUCTURE_IDENTITY_CHANGED', 'unknown', path, a.internalId, b.internalId);
    return;
  }
  if (a.name !== b.name) add('STRUCTURE_NAME_CHANGED', 'unknown', path, a.name, b.name);
  const sameShell = layout(previous.bytes) === layout(candidate.bytes) &&
    isDeepStrictEqual(previous.wrapper, candidate.wrapper) &&
    isDeepStrictEqual(previous.shell, candidate.shell);
  if (!sameShell) {
    add('STRUCTURE_WIRE_CHANGED', 'unknown', path);
  }
  const oldIds = a.fields.map(member => member.memberId), nextIds = b.fields.map(member => member.memberId);
  const newMembers = b.fields.filter(member => !oldIds.includes(member.memberId));
  const absent = a.fields.filter(member => !nextIds.includes(member.memberId));
  const names = new Set(absent.map(member => member.name));
  for (const member of absent) {
    const sameName = newMembers.find(item => item.name === member.name);
    add(sameName ? 'MEMBER_IDENTITY_CHANGED' : 'MEMBER_REMOVED', sameName ? 'unknown' : 'documented_risk',
      `${path}.members.${member.memberId}`, member, sameName ?? null);
  }
  const retained = nextIds.filter(id => oldIds.includes(id));
  if (!isDeepStrictEqual(retained, oldIds.filter(id => nextIds.includes(id))) ||
      (newMembers.length > 0 && !absent.length && !isDeepStrictEqual(nextIds.slice(0, oldIds.length), oldIds))) {
    add('MEMBER_ORDER_CHANGED', 'unknown', path, oldIds, nextIds);
  }
  for (const [index, member] of a.fields.entries()) {
    const nextIndex = nextIds.indexOf(member.memberId);
    if (nextIndex < 0) continue;
    const other = b.fields[nextIndex], location = `${path}.members.${member.memberId}`;
    if (member.name !== other.name) add('MEMBER_NAME_CHANGED', 'unknown', location, member.name, other.name);
    if (member.typeId !== other.typeId) {
      add('MEMBER_TYPE_CHANGED', member.type && other.type ? 'documented_risk' : 'unknown', location, member.typeId, other.typeId);
    } else if (!previous.members.every((side, i) => side[index].equals(candidate.members[i][nextIndex]))) {
      add('MEMBER_WIRE_CHANGED', 'unknown', location);
    }
  }
  if (!newMembers.length && !absent.length && isDeepStrictEqual(oldIds, nextIds) &&
      isDeepStrictEqual(previous.members, candidate.members) && !previous.bytes.equals(candidate.bytes) && sameShell) {
    add('STRUCTURE_WIRE_CHANGED', 'unknown', path);
  }
  for (const member of newMembers.filter(item => !names.has(item.name))) {
    const ordinal = nextIds.indexOf(member.memberId);
    const known = sameShell && a.name === b.name && !absent.length &&
      isDeepStrictEqual(nextIds.slice(0, oldIds.length), oldIds) &&
      previous.mirrors.every((mirror, i) => retainsMirror(mirror, candidate.mirrors[i], oldIds.length)) &&
      candidate.members.every(side => reviewedScalar(side[ordinal], member));
    add('MEMBER_ADDED', known ? 'documented_additive' : 'unknown', `${path}.members.${member.memberId}`, null, member);
  }
  // The official rule covers the added declaration. The revised multi-member role layout is unwitnessed.
  if (newMembers.length && !absent.length) add('MEMBER_ROLE_UPGRADE_UNVERIFIED', 'unknown', path);
  else if (!isDeepStrictEqual(previous.roles, candidate.roles)) add('ROLE_WIRE_CHANGED', 'unknown', path);
}

function sameRegistry(previous, candidate, addedStructure) {
  if (isDeepStrictEqual(previous, candidate)) return true;
  if (!addedStructure) return false;
  let removed = 0;
  const remainder = candidate.map(tab => {
    if (n(tab, 1) !== 33 || matches(tab, 3).length !== 1) return tab;
    const body = one(tab, 3);
    const keep = fields(body).filter(part => {
      if (part.id !== 5 || part.wire !== 2 || layout(part.data) !== '1:0 2:0' ||
          n(part.data, 1) !== 4600 || n(part.data, 2) !== addedStructure) return true;
      removed++;
      return false;
    });
    return replace(tab, 3, 2, raw(keep));
  });
  return removed === 1 && isDeepStrictEqual(previous, remainder);
}

function compare(previous, candidate, add) {
  if (previous.layoutReason || candidate.layoutReason) {
    add('LAYOUT_UNKNOWN', 'unknown', 'nativeSave', previous.layoutReason ?? null, candidate.layoutReason ?? null);
    return;
  }
  const a = previous.template, b = candidate.template;
  if (a && (!b || a.id !== b.id)) add('TEMPLATE_REMOVED', 'documented_risk', `templates.${a.id}`, a.id, b?.id ?? null);
  if (b && (!a || a.id !== b.id)) add('TEMPLATE_ADDED', 'unknown', `templates.${b.id}`, null, b.id);
  let addedStructure = null;
  if (a && b && a.id === b.id) {
    const location = `templates.${a.id}`;
    if (a.name !== b.name) add('TEMPLATE_NAME_CHANGED', 'unknown', location, a.name, b.name);
    if (a.enabled !== b.enabled) add('TEMPLATE_ENABLED_CHANGED', 'unknown', location, a.enabled, b.enabled);
    if (a.structId !== null && b.structId === null) add('SLOT_BINDING_REMOVED', 'documented_risk', `${location}.slot`, a.structId, null);
    if (a.structId !== null && b.structId !== null && a.structId !== b.structId) {
      add('SLOT_STRUCTURE_CHANGED', 'documented_risk', `${location}.slot`, a.structId, b.structId);
    }
    if (a.structId !== null && a.structId === b.structId && a.length !== b.length) {
      const shorter = b.length < a.length;
      add(shorter ? 'LENGTH_SHORTENED' : 'LENGTH_INCREASED', shorter ? 'documented_risk' : 'unknown', `${location}.slot.outerLength`, a.length, b.length);
    }
    if (a.structId === null && b.structId !== null) {
      const added = candidate.structures.get(b.structId), original = previous.structures.get(b.structId);
      const descriptor = replace(a.descriptor, 2, 2, replace(a.slot, 2, 2, b.reference));
      const witnessedDelta = b.record.equals(replace(a.record, 2, 2, descriptor));
      const rolesReviewed = original
        ? original.bytes.equals(added.bytes) && isDeepStrictEqual(original.roles, added.roles)
        : reviewedNewStructureRoles(added.value);
      const known = a.enabled && b.enabled && a.name === b.name && a.length === b.length &&
        witnessedDelta && reviewedSlotStructure(added) && rolesReviewed;
      add('SLOT_STRUCTURE_ADDED', known ? 'documented_additive' : 'unknown', `${location}.slot`, null, b.structId);
      if (known && !previous.structures.has(b.structId)) addedStructure = b.structId;
    }
    if (a.name === b.name && a.enabled === b.enabled && a.length === b.length && a.structId === b.structId && !a.record.equals(b.record)) {
      add('TEMPLATE_WIRE_CHANGED', 'unknown', location);
    }
  }
  for (const [id, row] of previous.structures) {
    const next = candidate.structures.get(id), location = `structures.${id}`;
    if (!next) {
      if (a?.structId !== id) add('UNBOUND_STRUCTURE_REMOVED', 'unknown', location, id, null);
    } else if (a?.structId === id && b?.structId === id) {
      compareMembers(row, next, location, add);
    } else if (!row.bytes.equals(next.bytes) || !isDeepStrictEqual(row.roles, next.roles)) {
      add('UNBOUND_STRUCTURE_WIRE_CHANGED', 'unknown', location);
    }
  }
  for (const id of candidate.structures.keys()) {
    if (!previous.structures.has(id) && id !== addedStructure && id !== b?.structId) add('UNBOUND_STRUCTURE_ADDED', 'unknown', `structures.${id}`, null, id);
  }
  if (!sameRegistry(previous.registration, candidate.registration, addedStructure)) add('REGISTRATION_WIRE_CHANGED', 'unknown', 'f6.nativeRegistrations');
  if (!previous.previews.equals(candidate.previews)) add('OPAQUE_SAVE_WIRE_CHANGED', 'unknown', 'f31.f3');
}

export function compareNativeSaveUpgrade(args) {
  const parsed = compareNativeSaveUpgradeSchema.safeParse(args);
  if (!parsed.success) fail('INVALID_ARGUMENT', 'Invalid native save upgrade arguments.', {issues: parsed.error.issues});
  const {previous: old, candidate: next, levelIdentity} = parsed.data;
  const previous = readSnapshot(old, levelIdentity, 'previous'), candidate = readSnapshot(next, levelIdentity, 'candidate');
  const findings = [];
  compare(previous, candidate, (code, status, path, previous, candidate) => findings.push({code, status, path,
    ...(previous === undefined ? {} : {previous}), ...(candidate === undefined ? {} : {candidate})}));
  const status = ['documented_risk', 'unknown', 'documented_additive'].find(state => findings.some(item => item.status === state)) ?? 'unchanged';
  const stamp = ({mapPath, sourceSha256, editorVersion, template}) => ({mapPath, sourceSha256, editorVersion: editorVersion ?? null,
    activeTemplateId: template?.enabled ? template.id : null});
  return {status, levelIdentity, previous: stamp(previous), candidate: stamp(candidate), findings,
    scope: 'Offline comparison against the recommendations for an already published native save configuration. Published state and platform outcomes are outside this comparison.',
    guide, capacity: {status: 'unknown', documentedLimit: 10000, observedUsage: null},
    verification: {officialImport: 'unknown', runtime: 'unknown', persistence: 'unknown', capacity: 'unknown'}};
}
