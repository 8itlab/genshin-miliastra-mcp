import {isDeepStrictEqual} from 'node:util';
import {inspectBytes} from '../adapter.mjs';
import {fields, one, replace, varint} from './wire.mjs';

const expectedRoleContexts = ['20000', '20001', '20002', '20007'];
const nativeFamilies = [22, 50, 128, 142, 169];
const nativePinPaths = ['3.110.2.4.100.100.1', '3.110.5.100.1.100.1', '3.110.5.100.1.101.1'];

const check = (condition, reason) => { if (!condition) throw new Error(reason); };
const isNumber = (bytes, id, value) => fields(bytes).some(part => part.id === id && part.wire === 0 && part.value === value);
function messages(bytes, id) {
  return fields(bytes).filter(part => part.id === id).map(part => {
    check(part.wire === 2, `Expected a message in field ${id}.`);
    return part.data;
  });
}

function normalizedSaveLibrary(level) {
  const save = one(level, 31), record = one(save, 1), descriptor = one(record, 2);
  const slot = one(descriptor, 2), length = one(slot, 3, 0);
  check(length === 1n || length === 2n, 'The cross-level slot length must be one of the two observed values.');
  return replace(save, 1, 2, replace(record, 2, 2, replace(descriptor, 2, 2, replace(slot, 3, 0, 1))));
}

function registrationTabs(level, {templateId, structId}) {
  const library = messages(one(level, 6), 1);
  return [[31n, 4400n, templateId], [33n, 4600n, structId]].map(([kind, code, id]) => {
    const tabs = library.filter(tab => isNumber(tab, 1, kind));
    check(tabs.length === 1 && one(tabs[0], 1, 0) === kind, 'Expected one native registration tab per kind.');
    const [tab] = tabs;
    const rows = messages(one(tab, 3), 5), nested = messages(tab, 2).flatMap(folder => messages(folder, 4));
    check(!nested.length && rows.length === 1 &&
      one(rows[0], 1, 0) === code && one(rows[0], 2, 0) === BigInt(id),
    'Expected one native registration row for the declared template or structure.');
    return tab;
  });
}

export function verifyCrossLevelContext(target, witness, binding) {
  check(normalizedSaveLibrary(target).equals(normalizedSaveLibrary(witness)), 'Native save bytes differ beyond the observed slot length.');
  check(isDeepStrictEqual(registrationTabs(target, binding), registrationTabs(witness, binding)), 'Native registration tab bytes differ.');
}

export function crossLevelTemplates(templates) {
  return templates.map(({entries, ...template}) => ({...template,
    entries: entries?.map(({outerLength: _observedLength, ...entry}) => entry) ?? null}));
}

export function verifyCrossLevelRoles(structures) {
  check(structures.length === 1, 'Expected one native structure in the cross-level profile.');
  const {nodeReferencesByGraphType: roles, nodeReferences} = structures[0];
  check(Object.values(nodeReferences).flat().length === 9 &&
    isDeepStrictEqual(Object.keys(roles), expectedRoleContexts) &&
    expectedRoleContexts.every(context => roles[context].assemble.length === 1 &&
      roles[context].split.length === 1 && roles[context].modify.length === (context === '20000' ? 1 : 0)),
  'Expected nine uniquely registered structure roles in the observed graph contexts.');
}

function observedWitnessIds(payload, bytes, levelIdentity) {
  const templates = messages(one(payload, 4), 1).map(record => Number(one(record, 1, 0)));
  const controls = messages(payload, 9).flatMap(library => messages(library, 502))
    .filter(record => messages(record, 505).some(component => isNumber(component, 502, 22n)))
    .map(record => Number(one(record, 501, 0)));
  const {entities, graphs, uiConfigurations} = inspectBytes(bytes);
  const ids = [Number(levelIdentity), ...templates, ...controls, ...uiConfigurations.map(record => record.gameId),
    ...entities.map(record => record.id), ...graphs.map(record => record.id)];
  check(ids.every(id => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff), 'Cannot enumerate the witness reference IDs.');
  return [...new Set(ids)];
}

function withMaskedData(part, data) {
  const header = part.raw.subarray(0, part.raw.length - part.data.length);
  return Buffer.concat([header, data]);
}

function maskStructure(bytes, paths, id) {
  return Buffer.concat(fields(bytes).map(part => {
    const exact = paths.includes(String(part.id));
    if (exact && part.wire === 0 && part.value === BigInt(id)) {
      const encoded = varint(id);
      check(part.raw.subarray(-encoded.length).equals(encoded), 'A structure identity is not canonically encoded.');
      return Buffer.concat([part.raw.subarray(0, -encoded.length), Buffer.alloc(encoded.length)]);
    }
    const prefix = `${part.id}.`;
    const nested = paths.filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length));
    if (!nested.length || part.wire !== 2) return part.raw;
    return withMaskedData(part, maskStructure(part.data, nested, id));
  }));
}

function maskNode(node, id, roleIds) {
  const family = Number(one(one(node, 2), 5, 0));
  const native = roleIds.includes(family) || (nativeFamilies.includes(family) && messages(node, 10).length === 1);
  if (!native) return node;
  return Buffer.concat(fields(node).map(part => {
    if (part.id === 10 && part.wire === 2) return withMaskedData(part, maskStructure(part.data, ['100.1'], id));
    if (part.id === 4 && part.wire === 2 &&
        (isNumber(part.data, 4, 25n) || isNumber(part.data, 4, 26n))) {
      return withMaskedData(part, maskStructure(part.data, nativePinPaths, id));
    }
    return part.raw;
  }));
}

function maskAffiliation(affiliation, id) {
  return Buffer.concat(fields(affiliation).map(part => {
    if (part.id === 1 && part.wire === 2) return withMaskedData(part, maskStructure(part.data, ['100.1'], id));
    if (part.id !== 3 || part.wire !== 2) return part.raw;
    return withMaskedData(part, Buffer.concat(fields(part.data).map(pin => {
      if (![102, 103].includes(pin.id) || pin.wire !== 2) return pin.raw;
      const type = one(one(pin.data, 4), 3, 0);
      const structurePath = type === 25n ? '4.104.2' : type === 26n ? '4.102.1.104.2' : null;
      return structurePath ? withMaskedData(pin, maskStructure(pin.data, [structurePath], id)) : pin.raw;
    })));
  }));
}

function identityPatterns(id) {
  const little = Buffer.alloc(4), big = Buffer.alloc(4);
  little.writeUInt32LE(id);
  big.writeUInt32BE(id);
  return [varint(id), little, big, Buffer.from(String(id)), Buffer.from(String(id), 'utf16le')];
}

export function verifyEmittedWitnessReferences(graph, witness, structure, roleIds) {
  const donorIds = observedWitnessIds(witness.payload, witness.bytes, witness.levelIdentity);
  const borrowed = fields(graph).filter(part => part.id !== 1 && part.id !== 2);
  const original = borrowed.map(part => part.raw);
  const {structId} = structure;
  const masked = borrowed.map(part => {
    if (part.id === 3 && part.wire === 2) return withMaskedData(part, maskNode(part.data, structId, roleIds));
    if (part.id === 7 && part.wire === 2) return withMaskedData(part, maskAffiliation(part.data, structId));
    return part.raw;
  });
  for (const id of donorIds) {
    const records = id === structId ? masked : original;
    check(!identityPatterns(id).some(pattern => records.some(record => record.includes(pattern))),
      `Emitted graph contains a reference to witness ID ${id} outside its observed native binding paths.`);
  }
}
