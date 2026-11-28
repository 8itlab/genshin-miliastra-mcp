import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {fail, inspectBytes, sha} from '../adapter.mjs';
import {achievementGraphBindingsSchema, validateAchievementGraphBindingsSource, verifyAchievementGraphBindings} from './achievement-graph-bindings.mjs';
import {crossLevelTemplates, verifyCrossLevelContext, verifyCrossLevelRoles, verifyEmittedWitnessReferences} from './native-save-cross-level.mjs';
import {graphSlot, playerTemplateOf, readLevel, verifyNativeContext} from './native-save-graph.mjs';
import {inspectSaveConfigBytes} from './save-config.mjs';
import {publishVerifiedSaveCopy} from './save-copy.mjs';
import {container, field, fields, one, replace, wrap} from './wire.mjs';

export const nativeSaveBuildMarkers = Object.freeze({read: '__MCP_NATIVE_SAVE_READ__', write: '__MCP_NATIVE_SAVE_WRITE__'});
const id = z.number().int().min(1).max(0xffffffff);
const checksum = z.string().regex(/^[a-f0-9]{64}$/);
const levelId = z.string().regex(/^[1-9]\d*$/);
const achievementPlanSchema = z.object({
  mapping: achievementGraphBindingsSchema,
  bindings: z.array(achievementGraphBindingsSchema.shape.serials.element.extend({
    nodeId: z.union([z.literal(644), z.literal(645), z.literal(646)]),
  })).min(1),
}).strict();
const input = z.object({
  mapPath: z.string().min(1), witnessMapPath: z.string().min(1), sourceSha256: checksum, witnessSha256: checksum,
  levelIdentity: levelId, witnessLevelIdentity: levelId.optional(), graphId: id, witnessGraphId: id,
  binding: z.object({templateId: id, structId: id, member: z.string().min(1).max(200)}).strict(),
  compiledGia: z.instanceof(Buffer), compiledIr: z.instanceof(Buffer),
  achievementPlan: achievementPlanSchema.optional(),
  outputName: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/).optional(),
}).strict();
const empty = Buffer.alloc(0);
const utf8 = new TextDecoder('utf-8', {fatal: true});
const checked = (condition, reason) => { if (!condition) throw new Error(reason); };
const messages = (bytes, tag) => fields(bytes).filter(entry => entry.id === tag).map(entry => {
  checked(entry.wire === 2, `Expected message field ${tag}.`);
  return entry.data;
});
const int = (bytes, tag) => Number(one(bytes, tag, 0));
const optionalInt = (bytes, tag) => fields(bytes).some(entry => entry.id === tag) ? int(bytes, tag) : 0;
const same = (a, b, reason) => checked(isDeepStrictEqual(a, b), reason);
const family = node => int(one(node, 2), 5);
const nodeIndex = node => int(node, 1);
const readText = (bytes, tag) => utf8.decode(one(bytes, tag));

function verify(code, action) {
  try { return action(); }
  catch (error) {
    fail(`NATIVE_SAVE_BUILD_${code}`, 'Cannot verify the native save graph build.', {reason: error.details?.reason ?? error.message});
  }
}

function sourceFile(file, expected) {
  let bytes;
  try { bytes = fs.readFileSync(file); }
  catch (error) { fail('INVALID_MAP_PATH', 'Could not read the native save build input.', {reason: error.code ?? error.message}); }
  if (sha(bytes) !== expected) fail('NATIVE_SAVE_BUILD_STALE', 'The input GIL changed after inspection.', {reason: 'Input SHA-256 mismatch.'});
  return bytes;
}

function targetContext(args, targetBytes, witnessBytes) {
  const target = readLevel(targetBytes), witness = readLevel(witnessBytes);
  const crossLevel = args.witnessLevelIdentity !== undefined;
  const {levelIdentity, witnessLevelIdentity = levelIdentity} = args;
  checked(!crossLevel || witnessLevelIdentity !== levelIdentity, 'The cross-level witness identity must differ from the target.');
  same([target.levelIdentity, witness.levelIdentity], [levelIdentity, witnessLevelIdentity], 'Declared level identity does not match the inputs.');
  const targetSlot = graphSlot(target.payload, args.graphId), witnessSlot = graphSlot(witness.payload, args.witnessGraphId);
  checked(fields(targetSlot.bytes).every(entry => entry.id === 1 || entry.id === 2), 'The player graph slot is not empty.');
  const targetOwner = playerTemplateOf(target.payload, args.graphId);
  same(playerTemplateOf(witness.payload, args.witnessGraphId), targetOwner, 'Player template identity differs.');
  const definitions = payload => fields(one(payload, 10)).filter(entry => entry.id !== 1).map(entry => entry.raw);
  same(definitions(target.payload), definitions(witness.payload), 'Native graph library definitions differ.');
  if (crossLevel) verifyCrossLevelContext(target.payload, witness.payload, args.binding);
  else same(one(target.payload, 31), one(witness.payload, 31), 'Native save domain differs.');
  return {targetSlot, witnessSlot, target, witness, targetOwner, crossLevel};
}

function nativeBinding(args, context, targetBytes, witnessBytes) {
  const {binding} = args;
  const a = inspectSaveConfigBytes(args.mapPath, targetBytes), b = inspectSaveConfigBytes(args.witnessMapPath, witnessBytes);
  checked(!a.issues.length && !b.issues.length && a.templates.length === 1 && b.templates.length === 1,
    'Both files must expose a single unambiguous template.');
  if (context.crossLevel) {
    same(crossLevelTemplates(a.templates), crossLevelTemplates(b.templates), 'Template registration or slot binding differs.');
    verifyCrossLevelRoles(a.structures);
  } else same(a.templates, b.templates, 'Template registration or slot binding differs.');
  same(a.structures, b.structures, 'Native structure registration differs.');
  const anchor = verifyNativeContext({bytes: targetBytes, ...context.target}, context.witnessSlot.bytes, args.mapPath, args.graphId);
  same([anchor.templateId, anchor.structId], [binding.templateId, binding.structId], 'Binding does not match the enabled registered slot.');
  const structure = a.structures.find(item => item.structId === binding.structId);
  same(structure.fields.map(member => [member.name, member.typeId]), [[binding.member, 3]], 'Expected one integer member with the declared name.');
  const roles = structure.nodeReferencesByGraphType[20000];
  return {anchor, structure, roles, library: one(context.target.payload, 10)};
}

function pins(node) {
  const found = new Map();
  for (const pin of messages(node, 4)) {
    const index = one(pin, 1), key = `${int(index, 1)}:${optionalInt(index, 2)}`;
    checked(!found.has(key), `Repeated pin ${key}.`);
    found.set(key, pin);
  }
  return found;
}

function nodes(graph) {
  const found = new Map();
  for (const node of messages(graph, 3)) {
    const index = nodeIndex(node);
    checked(index > 0 && index <= 0x7fffffff && !found.has(index), 'Invalid or repeated graph node index.');
    found.set(index, node);
  }
  return found;
}

function matchHeader(bytes, expectedFamily, kind) {
  same([int(bytes, 1), int(bytes, 2), int(bytes, 3), int(bytes, 5)], [10001, 20000, kind, expectedFamily], 'Unexpected native node header.');
}

function typedPin(pin, type, index, structId) {
  const outer = one(pin, 3), concrete = one(outer, 110), value = one(concrete, 2);
  const itemType = one(value, 4), server = one(itemType, 100);
  same([int(pin, 4), int(outer, 1), int(concrete, 1), int(value, 1), int(itemType, 1),
    int(server, 1), int(server, 2), int(one(server, 100), 1)],
  [type, 10000, index, type === 25 ? 10001 : 10002, 1, type, 1, structId], 'Unexpected native composite pin typing.');
  checked(one(concrete, 5).length > 0, 'Missing concrete container descriptor.');
  checked(one(value, type === 25 ? 108 : 109).length === 0, 'Expected an empty native container placeholder.');
}

function affiliationSchema(bytes, nodeFamily, structId) {
  const expected = new Map([
    [50, [[3, 0, 1], [3, 1, 6], [3, 2, 4], [4, 0, 26]]],
    [142, [[3, 0, 26], [4, 0, 3]]],
    [128, [[3, 0, 26], [3, 1, 3], [4, 0, 25]]],
    [169, [[3, 0, 3], ...Array.from({length: 100}, (_, i) => [3, i + 1, 25]), [4, 0, 26]]],
    [22, [[3, 0, 1], [3, 1, 6], [3, 2, 26], [3, 3, 4], [3, 4, 4]]],
  ]).get(nodeFamily);
  const actual = [102, 103].flatMap((tag, i) => messages(bytes, tag).map(pin => {
    const index = one(pin, 3), info = one(pin, 4), kind = int(index, 1), type = int(info, 3);
    checked(kind === i + 3 && type === int(info, 4), 'Witness affiliation pin direction or type differs.');
    if (type === 25 || type === 26) {
      const struct = type === 25 ? info : one(one(info, 102), 1);
      checked(int(one(struct, 104), 2) === structId, 'Witness affiliation embeds a different structure ID.');
    }
    return [kind, optionalInt(index, 2), type];
  }));
  same(actual, expected, 'Witness affiliation pin schema differs.');
}

function witnessProfile(graph, binding, member) {
  const {structure, roles, library} = binding, structId = structure.structId;
  const roleIds = [roles.assemble[0], roles.split[0]];
  const profiles = new Map([[50, [175, 23]], [142, [10, 79]], [128, [10, 73]], [169, [10, 47]], [22, [175, 27]]]);
  const known = new Map();
  for (const node of nodes(graph).values()) {
    const nodeFamily = family(node);
    if ((!profiles.has(nodeFamily) || !messages(node, 10).length) && !roleIds.includes(nodeFamily)) continue;
    checked(!known.has(nodeFamily), `Ambiguous witness node family ${nodeFamily}.`);
    known.set(nodeFamily, node);
  }
  const affiliations = new Map();
  for (const entry of messages(graph, 7)) {
    const info = one(entry, 1), header = one(info, 1), nodeFamily = int(header, 5);
    checked(profiles.has(nodeFamily) && !affiliations.has(nodeFamily), 'Unexpected or duplicate witness affiliation.');
    const [subtype, graphType] = profiles.get(nodeFamily);
    const node = known.get(nodeFamily);
    matchHeader(header, nodeFamily, 22000);
    same([int(info, 2), int(info, 3), int(one(info, 100), 1), int(one(entry, 2), 1)],
      [subtype, 1, structId, graphType], 'Witness affiliation identity differs.');
    affiliationSchema(one(entry, 3), nodeFamily, structId);
    checked(node && one(node, 2).equals(header) && one(node, 10).equals(info) && !messages(node, 3).length,
      'Witness native node and affiliation disagree.');
    affiliations.set(nodeFamily, entry);
  }
  checked(affiliations.size === profiles.size, 'Incomplete native save graph witness.');
  for (const [nodeFamily, pin, type, index] of [[50, '4:0', 26, 22], [142, '3:0', 26, 10], [128, '3:0', 26, 10],
    [128, '4:0', 25, 10], [169, '3:1', 25, 10], [169, '4:0', 26, 10], [22, '3:2', 26, 22]]) {
    typedPin(pins(known.get(nodeFamily)).get(pin), type, index, structId);
  }
  for (const nodeFamily of [50, 22]) {
    const namePin = pins(known.get(nodeFamily)).get('3:1');
    same(readText(one(one(namePin, 3), 105), 1), structure.name, 'Witness variable alias differs from the bound structure name.');
    checked(!messages(namePin, 5).length && int(namePin, 4) === 6, 'Witness variable alias must be a fixed string.');
  }
  same(int(pins(known.get(128)).get('3:1'), 4), 3, 'Witness index has the wrong scalar type.');
  same(optionalInt(one(one(pins(known.get(128)).get('3:1'), 3), 102), 1), 0, 'Witness index is not zero.');
  const listInputs = [...pins(known.get(169))].filter(([pin]) => pin.startsWith('3:'));
  checked(listInputs.length === 100 && listInputs.every(([key], index) => key === `3:${index + 1}`), 'Unexpected list assembly input slots.');
  for (const [, pin] of listInputs) typedPin(pin, 25, 10, structId);
  same(listInputs.filter(([, pin]) => messages(pin, 5).length).map(([pin]) => pin), ['3:1'], 'Witness list has multiple populated rows.');
  same([...pins(known.get(22)).keys()].filter(key => key.startsWith('3:')).sort(), ['3:0', '3:1', '3:2'],
    'Unexpected native Set input pins.');
  for (const [nodeFamily, direction, kind] of [[roleIds[0], 102, 3], [roleIds[1], 103, 4]]) {
    const node = known.get(nodeFamily);
    matchHeader(one(node, 2), nodeFamily, 22001);
    matchHeader(one(node, 3), nodeFamily, 22001);
    const definitions = messages(library, 2).flatMap(record => messages(record, 1)).filter(definition =>
      messages(definition, 4).flatMap(head => messages(head, 1)).some(head =>
        optionalInt(head, 2) === 20000 && optionalInt(head, 5) === nodeFamily));
    checked(definitions.length === 1, 'Expected exactly one server structure definition.');
    const scalar = one(definitions[0], direction), index = one(scalar, 3), type = one(scalar, 4);
    same([readText(scalar, 1), int(index, 1), optionalInt(index, 2), int(type, 1), int(type, 3), int(type, 4)],
      [member, kind, 0, 2, 3, 3], 'Structure member has an unverified pin declaration.');
  }
  const assemblyValue = pins(known.get(roleIds[0])).get('3:0'), scalar = one(assemblyValue, 3);
  same([int(assemblyValue, 4), int(scalar, 1), messages(scalar, 102).length], [3, 2, 1], 'Assembly witness needs a scalar input.');
  same(int(pins(known.get(roleIds[1])).get('3:0'), 4), 25, 'Split witness needs a structure input.');
  return {known, affiliations: [...affiliations.values()], roleIds};
}

function verifyCrossLevelWiring(graph, {known, roleIds}) {
  const [assemble, split] = roleIds;
  const expected = [
    [50, {'3:0': 71}], [142, {'3:0': 50}], [128, {'3:0': 50}],
    [assemble, {}], [split, {'3:0': 128}], [169, {'3:1': assemble}],
    [22, {'3:0': 71, '3:2': 169}],
  ];
  const witnessNodes = nodes(graph), playerSources = new Set();
  for (const [nodeFamily, links] of expected) {
    const connected = [...pins(known.get(nodeFamily))].filter(([, pin]) => messages(pin, 5).length);
    same(connected.map(([key]) => key).sort(), Object.keys(links).sort(),
      `Unexpected connected pins on witness node family ${nodeFamily}.`);
    for (const [key, pin] of connected) {
      const link = one(pin, 5), target = int(link, 1), source = witnessNodes.get(target);
      const sourceFamily = links[key];
      checked(source && family(source) === sourceFamily &&
        (sourceFamily === 71 || target === nodeIndex(known.get(sourceFamily))), 'Witness edge does not match its expected source node.');
      if (sourceFamily === 71) playerSources.add(target);
      same(fields(link).map(({id, wire}) => [id, wire]), [[1, 0], [2, 2], [3, 2]],
        'Witness edge contains unrecognized fields.');
      const output = one(link, 2);
      checked(output.equals(one(link, 3)) && int(output, 1) === 4 && optionalInt(output, 2) === 0 &&
        fields(output).every(({id, wire}) => [1, 2].includes(id) && wire === 0), 'Witness edge uses an unrecognized output pin.');
    }
  }
  checked(playerSources.size === 1, 'Witness Get and Set must use the same observed player output.');
}

const dependency = arg => arg?.type === 'conn' ? arg.value.node_id : null;
function stockEdges(raw, irNode, stock) {
  const flow = [], data = [];
  for (const [key, pin] of pins(raw)) {
    const [kind, index] = key.split(':').map(Number);
    for (const link of messages(pin, 5)) {
      const target = int(link, 1), end = one(link, 2);
      checked(stock.has(target) && end.equals(one(link, 3)), 'Stock graph contains an ambiguous or dangling edge.');
      if (kind === 2 && int(end, 1) === 1) flow.push([target, index, optionalInt(end, 2)]);
      else if (kind === 3 && int(end, 1) === 4) data.push([target, optionalInt(end, 2)]);
      else throw new Error('Unsupported stock pin edge.');
    }
  }
  const expectedFlow = (irNode.next ?? []).map(edge => typeof edge === 'number' ? [edge, 0, 0] :
    [edge.node_id, edge.source_index ?? 0, edge.target_index ?? 0]);
  const expectedData = (irNode.args ?? []).filter(arg => arg.type === 'conn').map(arg => [dependency(arg), arg.value.index]);
  same(flow.sort(), expectedFlow.sort(), 'Stock GIA execution edges differ from compiled IR.');
  same(data.sort(), expectedData.sort(), 'Stock GIA data edges differ from compiled IR.');
}

function stockProgram(gia, irBytes, slot, graphId) {
  const root = container(gia);
  checked(gia.readUInt32BE(12) === 3 && !messages(root, 2).length, 'Expected a standalone compiled graph GIA.');
  const graph = [1, 13, 1, 1].reduce((body, tag) => one(body, tag), root);
  checked(fields(graph).every(entry => [1, 2, 3, 5, 6].includes(entry.id)), 'Stock graph has unsupported graph metadata.');
  same(one(graph, 1), slot.header, 'Compiled graph header differs from its target.');
  same(one(graph, 2), slot.name, 'Compiled graph name differs from its target.');
  const documents = JSON.parse(utf8.decode(irBytes));
  checked(Array.isArray(documents) && documents.length === 1, 'Expected one compiled IR document.');
  const [ir] = documents, stock = nodes(graph);
  checked(ir.ir_version === 1 && ir.ir_type === 'node_graph' && ir.graph.type === 'server' && ir.graph.sub_type === 'entity' &&
    ir.graph.mode === 'beyond' && ir.graph.id === graphId && ir.graph.name === utf8.decode(slot.name), 'Compiled IR identity differs.');
  checked(ir.nodes.length === stock.size && stock.size <= 2998, 'Compiled node counts disagree or exceed the supported limit.');
  const byId = new Map(ir.nodes.map(node => [node.id, node]));
  checked(byId.size === stock.size, 'Repeated compiled IR node ID.');
  for (const [index, raw] of stock) {
    const irNode = byId.get(index), nodeFamily = family(raw);
    checked(irNode && typeof irNode.type === 'string' && !/signal|structure|composite/i.test(irNode.type) &&
      nodeFamily > 0 && nodeFamily < 200000 && int(one(raw, 2), 3) === 22000 && !messages(raw, 10).length,
    'Stock code includes unsupported node metadata.');
    const concrete = int(one(raw, 3), 5);
    checked(concrete > 0 && concrete < 200000, 'Stock graph includes an unresolved concrete node ID.');
    matchHeader(one(raw, 2), nodeFamily, 22000);
    matchHeader(one(raw, 3), concrete, 22000);
    stockEdges(raw, irNode, stock);
  }
  const select = (type, marker, familyId) => {
    const matches = ir.nodes.filter(node => node.type === type && node.args?.[1]?.type === 'str' && node.args[1].value === marker);
    checked(matches.length === 1 && family(stock.get(matches[0].id)) === familyId, 'Expected one marked Get and one marked Set.');
    return matches[0];
  };
  const get = select('get_custom_variable', nativeSaveBuildMarkers.read, 50);
  const set = select('set_custom_variable', nativeSaveBuildMarkers.write, 22);
  const list = byId.get(dependency(set.args[2]));
  checked(list?.type === 'assembly_list' && family(stock.get(list.id)) === 169 && list.args.length === 1, 'Expected one integer row expression.');
  same(set.args[3], {type: 'bool', value: false}, 'Trigger-event Set is unsupported.');
  const token = list.args[0];
  checked(token.type === 'int' || (token.type === 'conn' && token.value.type === 'int'), 'The write expression must produce a signed integer.');
  const consumers = source => ir.nodes.filter(node => node.args?.some(arg => dependency(arg) === source));
  checked(consumers(list.id).length === 1 && consumers(list.id)[0] === set, 'The write placeholder has an unrelated consumer.');
  const readers = consumers(get.id);
  same(readers.map(reader => reader.type).sort(), ['get_corresponding_value_from_list', 'get_list_length'], 'Unexpected native list consumers.');
  const length = readers.find(reader => reader.type === 'get_list_length'), at = readers.find(reader => reader.type === 'get_corresponding_value_from_list');
  checked(family(stock.get(length.id)) === 142 && family(stock.get(at.id)) === 128 &&
    [length, at].every(node => dependency(node.args[0]) === get.id && node.args[0].value.type === 'int_list'), 'Expected typed length and index nodes.');
  same(at.args[1], {type: 'int', value: 0}, 'Only index zero is supported.');
  return {graph, stock, ir, get, set, length, at, list, token};
}

function verifyIndexGuard({ir, stock, length, at}) {
  const conditions = ir.nodes.filter(node => node.type === 'greater_than' && dependency(node.args[0]) === length.id &&
    isDeepStrictEqual(node.args[1], {type: 'int', value: 0}));
  const branches = conditions.length === 1 ? ir.nodes.filter(node => node.type === 'double_branch' && dependency(node.args[0]) === conditions[0].id) : [];
  checked(branches.length === 1, 'Expected one row-count-greater-than-zero branch.');
  const comparison = stock.get(conditions[0].id), branch = stock.get(branches[0].id);
  const limit = pins(comparison).get('3:1'), scalar = one(one(one(limit, 3), 110), 2);
  checked(family(comparison) === 232 && family(branch) === 2 && int(limit, 4) === 3 && !messages(limit, 5).length &&
    int(scalar, 1) === 2 && optionalInt(one(scalar, 102), 1) === 0 &&
    int(one(pins(comparison).get('3:0'), 5), 1) === length.id &&
    int(one(pins(branch).get('3:0'), 5), 1) === conditions[0].id, 'The encoded row count guard differs from its typed IR.');
  const dependent = new Set([at.id]), byId = new Map(ir.nodes.map(node => [node.id, node]));
  for (let size = 0; size !== dependent.size;) {
    size = dependent.size;
    for (const node of ir.nodes) if (node.args?.some(arg => dependent.has(dependency(arg)))) dependent.add(node.id);
  }
  function reachesConsumer(skipTrue) {
    const pending = ir.nodes.filter(node => node.type.startsWith('when_')).map(node => node.id), visited = new Set();
    while (pending.length) {
      const current = pending.pop();
      if (visited.has(current)) continue;
      visited.add(current);
      if (dependent.has(current)) return true;
      for (const edge of byId.get(current).next ?? []) {
        const target = typeof edge === 'number' ? edge : edge.node_id;
        checked(byId.has(target), 'Dangling IR flow edge.');
        if (!(skipTrue && current === branches[0].id && (edge.source_index ?? 0) === 0)) pending.push(target);
      }
    }
    return false;
  }
  checked(reachesConsumer(false) && !reachesConsumer(true), 'A row consumer bypasses the nonempty guard.');
}

function instantiate(node, index, editPin) {
  const stock = fields(replace(node, 1, 0, index)).filter(entry => entry.id !== 5 && entry.id !== 6);
  const float = (tag, value) => { const b = Buffer.alloc(4); b.writeFloatLE(value); return field(tag, 5, b); };
  return Buffer.concat([...stock.map(entry => {
    if (entry.id !== 4) return entry.raw;
    const pin = one(entry.data, 1), key = `${int(pin, 1)}:${optionalInt(pin, 2)}`;
    return field(4, 2, editPin(key, entry.data));
  }),
    float(5, (index - 1) % 8 * 400), float(6, Math.floor((index - 1) / 8) * 200)]);
}

function lower(program, profile) {
  const {stock, graph, get, set, length, at, list, token} = program;
  const {known, affiliations, roleIds} = profile;
  const assembleIndex = Math.max(...stock.keys()) + 1, splitIndex = assembleIndex + 1;
  checked(splitIndex <= 0x7fffffff, 'Native node indices exceed the range.');
  const reference = (pin, arg) => {
    const link = one(pin, 5);
    for (const tag of [2, 3]) {
      const end = one(link, tag);
      same([int(end, 1), optionalInt(end, 2)], [4, arg.value.index], 'Compiled edge output does not match IR.');
    }
    same(int(link, 1), dependency(arg), 'Compiled edge source does not match IR.');
    return link;
  };
  const argsLink = (node, pin, argument, type) => {
    const arg = node.args[argument], stockPin = pins(stock.get(node.id)).get(pin);
    checked(arg?.type === 'conn' && arg.value.type === type && stock.has(dependency(arg)), 'Unexpected compiled parameter type.');
    return reference(stockPin, arg);
  };
  const replacements = new Map();
  for (const [node, nodeFamily, links] of [
    [get, 50, {'3:0': argsLink(get, '3:0', 0, 'entity')}],
    [length, 142, {'3:0': argsLink(length, '3:0', 0, 'int_list')}],
    [at, 128, {'3:0': argsLink(at, '3:0', 0, 'int_list')}],
    [set, 22, {'3:0': argsLink(set, '3:0', 0, 'entity'), '3:2': argsLink(set, '3:2', 2, 'int_list')}],
  ]) {
    replacements.set(node.id, instantiate(known.get(nodeFamily), node.id, (key, pin) => links[key] ? replace(pin, 5, 2, links[key]) : pin));
  }
  const stockSetFlow = [...pins(stock.get(set.id))].filter(([key]) => key.startsWith('2:')).map(([, pin]) => field(4, 2, pin));
  checked([...pins(known.get(22)).keys()].every(key => !key.startsWith('2:')), 'The witness Set already has unsupported execution wiring.');
  replacements.set(set.id, Buffer.concat([replacements.get(set.id), ...stockSetFlow]));
  const retarget = (pin, target) => replace(pin, 5, 2, replace(one(pin, 5), 1, 0, target));
  replacements.set(list.id, instantiate(known.get(169), list.id,
    (key, pin) => key === '3:1' ? retarget(pin, assembleIndex) : pin));
  const assemble = instantiate(known.get(roleIds[0]), assembleIndex, (key, pin) => {
    checked(key === '3:0', 'Unexpected assembly instance member pin.');
    if (token.type === 'conn') {
      const linked = [...pins(stock.get(list.id)).values()].filter(input => messages(input, 5).length);
      checked(linked.length === 1, 'Expected one compiled integer input edge.');
      return Buffer.concat([...fields(pin).filter(entry => entry.id !== 3 && entry.id !== 5).map(entry => entry.raw),
        field(5, 2, reference(linked[0], token))]);
    }
    checked(Number.isInteger(token.value) && token.value >= -2147483648 && token.value <= 2147483647, 'Invalid signed integer literal.');
    const value = one(pin, 3), integer = token.value ? field(1, 0, BigInt.asUintN(64, BigInt(token.value))) : empty;
    return replace(pin, 3, 2, replace(value, 102, 2, integer));
  });
  const split = instantiate(known.get(roleIds[1]), splitIndex, (key, pin) => {
    checked(key === '3:0', 'Unexpected split instance pin.');
    return retarget(pin, at.id);
  });
  function useSplit(pin) {
    return Buffer.concat(fields(pin).map(entry => {
      if (entry.id !== 5 || int(entry.data, 1) !== at.id) return entry.raw;
      checked(entry.wire === 2 && int(pin, 4) === 3 && [2, 3].every(tag =>
        int(one(entry.data, tag), 1) === 4 && optionalInt(one(entry.data, tag), 2) === 0), 'Unexpected compiled read consumer.');
      return field(5, 2, replace(entry.data, 1, 0, splitIndex));
    }));
  }
  const output = Buffer.concat([...fields(graph).map(entry => {
    if (entry.id !== 3) return entry.raw;
    const index = nodeIndex(entry.data);
    return field(3, 2, replacements.get(index) ?? instantiate(entry.data, index, (_key, pin) => useSplit(pin)));
  }), field(3, 2, assemble), field(3, 2, split), ...affiliations.map(body => field(7, 2, body))]);
  checked(!Object.values(nativeSaveBuildMarkers).some(marker => output.includes(Buffer.from(marker))), 'A reserved compiler marker leaked into the native graph.');
  same(messages(output, 7), affiliations, 'Native graph affiliations changed during lowering.');
  checked(nodes(output).size === stock.size + 2, 'Native graph node count differs from the plan.');
  return output;
}

export function buildNativeSaveGraph(args, workspace) {
  const parsed = input.safeParse(args);
  if (!parsed.success) fail('INVALID_ARGUMENT', 'Invalid native save build arguments.', {issues: parsed.error.issues});
  const options = parsed.data;
  const {mapPath, witnessMapPath, sourceSha256, witnessSha256, graphId, witnessGraphId, levelIdentity, witnessLevelIdentity, outputName} = options;
  const targetBytes = sourceFile(mapPath, sourceSha256), witnessBytes = sourceFile(witnessMapPath, witnessSha256);
  const context = verify('CONTEXT_MISMATCH', () => targetContext(options, targetBytes, witnessBytes));
  const binding = verify('UNSUPPORTED', () => nativeBinding(options, context, targetBytes, witnessBytes));
  const profile = verify('UNSUPPORTED', () => witnessProfile(context.witnessSlot.bytes, binding, options.binding.member));
  if (context.crossLevel) {
    verify('WITNESS_WIRING', () => verifyCrossLevelWiring(context.witnessSlot.bytes, profile));
  }
  const achievementPlan = options.achievementPlan;
  let stockAchievements;
  if (achievementPlan) {
    const {mapping, bindings} = achievementPlan;
    validateAchievementGraphBindingsSource({mapPath, mapBytes: targetBytes, mapping});
    const serials = new Map(mapping.serials.map(({key, serial}) => [key, serial]));
    if (bindings.some(({key, serial}) => serials.get(key) !== serial) ||
        new Set(bindings.map(({key}) => key)).size !== serials.size) {
      fail('ACHIEVEMENT_BINDING_COMPILED_MISMATCH', 'The compilation plan differs from the pinned achievement mapping.', {graphId});
    }
    stockAchievements = verifyAchievementGraphBindings({gia: options.compiledGia, graphId, bindings});
  }
  const program = verify('INVALID_STOCK', () => stockProgram(options.compiledGia, options.compiledIr, context.targetSlot, graphId));
  verify('UNGUARDED_READ', () => verifyIndexGuard(program));
  const replacement = verify('INVALID_STOCK', () => lower(program, profile));
  if (context.crossLevel) {
    verify('WITNESS_REFERENCE', () => verifyEmittedWitnessReferences(replacement,
      {...context.witness, bytes: witnessBytes}, binding.structure, profile.roleIds));
  }
  const bytes = wrap(targetBytes, context.targetSlot.withGraph(replacement)), outputSha256 = sha(bytes), graphSha256 = sha(replacement);
  const rest = context.targetSlot.withGraph(empty);
  const graph = verify('READBACK_MISMATCH', () => {
    const inspected = inspectBytes(bytes).graphs.find(row => row.id === graphId);
    checked(inspected && inspected.editorCount <= 3000, 'Native graph exceeds the editor node limit.');
    return inspected;
  });
  return publishVerifiedSaveCopy({workspace, outputName, bytes, outputSha256, basename: 'native-save-build', errorPrefix: 'NATIVE_SAVE_BUILD',
    verify(output, staged) {
      sourceFile(mapPath, sourceSha256);
      sourceFile(witnessMapPath, witnessSha256);
      if (fs.existsSync(output) && [mapPath, witnessMapPath].some(file => fs.realpathSync.native(file) === fs.realpathSync.native(output))) {
        fail('NATIVE_SAVE_BUILD_OUTPUT_CONFLICT', 'The output must be separate from both inputs.');
      }
      const {readback, slot} = verify('READBACK_MISMATCH', () => {
        const readback = readLevel(staged), slot = graphSlot(readback.payload, graphId);
        checked(sha(staged) === outputSha256 && readback.levelIdentity === levelIdentity &&
          slot.bytes.equals(replacement) && slot.withGraph(empty).equals(rest), 'The staged GIL differs from the compiled graph or target context.');
        return {readback, slot};
      });
      let achievementReceipt;
      if (achievementPlan) {
        const {bindings, mapping} = achievementPlan;
        const actual = verifyAchievementGraphBindings({graphBytes: slot.bytes, graphId, bindings});
        if (!isDeepStrictEqual(actual, stockAchievements) || !one(readback.payload, 25).equals(one(context.target.payload, 25))) {
          fail('NATIVE_SAVE_BUILD_READBACK_MISMATCH', 'The written GIL changed the verified achievement pins or configuration.', {graphId});
        }
        achievementReceipt = {
          achievementBindings: {...mapping, sourceSha256: outputSha256},
          achievementBindingVerification: {status: 'static-readback-verified', sourceSha256, outputSha256,
            graphs: [actual], officialImport: 'unknown', runtime: 'unknown'},
        };
      }
      return {mapPath: output, outputSha256, sourceSha256, witnessSha256, levelIdentity, graphId, witnessGraphId, graphSha256,
        ...(context.crossLevel ? {witnessLevelIdentity} : {}),
        graph, ...binding.anchor, member: options.binding.member, ...achievementReceipt,
        verification: {status: 'static-readback-verified', officialImport: 'unknown', runtime: 'unknown', persistence: 'unknown'}};
    }});
}
