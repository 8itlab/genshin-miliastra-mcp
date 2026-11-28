import path from 'node:path';
import {irToGia} from 'genshin-ts/compiler/ir_to_gia_transform/index';
import {packageRoot} from '../../src/adapter.mjs';
import {nativeSaveBuildMarkers} from '../../src/scene/native-save-build.mjs';
import {container, field, fields, one, replace, wrap} from '../../src/scene/wire.mjs';
import {nativeSaveConfigFixture} from './native-save-config.mjs';

export const ids = {target: 1073741840, witness: 1073741837, level: '1073742001', template: 1073741825,
  structure: 1077936131, assemble: 1610613000, split: 1610613001, player: 1086324737};
export const targetName = '_GSTS_Synthetic_SaveBuild';
const asset = path.join(packageRoot, 'dist', 'src', 'thirdparty',
  'Genshin-Impact-Miliastra-Wonderland-Code-Node-Editor-Pack', 'protobuf', 'gia.proto');
const num = (tag, value) => field(tag, 0, value);
const msg = (tag, ...parts) => field(tag, 2, Buffer.concat(parts));
const text = (tag, value) => field(tag, 2, Buffer.from(value));
const header = (klass, kind, id) => Buffer.concat([num(1, klass), num(2, 20000), num(3, kind), num(5, id)]);
const ref = (kind, index = 0) => Buffer.concat([num(1, kind), ...(index ? [num(2, index)] : [])]);
const link = (node, index = 0) => msg(5, num(1, node), msg(2, ref(4, index)), msg(3, ref(4, index)));
const pin = (kind, index, type, ...body) => msg(4, msg(1, ref(kind, index)), msg(2, ref(kind, index)), num(4, type), ...body);
const composite = (type, index) => msg(3, num(1, 10000), num(2, 1), msg(110, num(1, index),
  msg(2, num(1, type === 25 ? 10001 : 10002), msg(4, num(1, 1),
    msg(100, num(1, type), num(2, 1), msg(100, num(1, ids.structure)))), msg(type === 25 ? 108 : 109)),
  msg(5, num(4, 1))));
const alias = msg(3, num(1, 5), msg(105, text(1, 'TestRow')));
function schema(family, structId = ids.structure, scalarCollision = false) {
  const descriptors = {
    50: [[3, 0, 1], [3, 1, 6], [3, 2, 4], [4, 0, 26]],
    142: [[3, 0, 26], [4, 0, 3]],
    128: [[3, 0, 26], [3, 1, 3], [4, 0, 25]],
    169: [[3, 0, 3], ...Array.from({length: 100}, (_, i) => [3, i + 1, 25]), [4, 0, 26]],
    22: [[3, 0, 1], [3, 1, 6], [3, 2, 26], [3, 3, 4], [3, 4, 4]],
  }[family];
  const structure = msg(104, num(2, structId));
  return msg(3, ...descriptors.map(([kind, index, type]) => msg(kind === 3 ? 102 : 103, msg(3, ref(kind, index)),
    msg(4, num(3, type), num(4, type), ...(type === 25 ? [structure] : type === 26 ?
      [msg(102, msg(1, num(1, 10001), structure))] : scalarCollision && type === 6 ? [structure] : [])))),
  text(2000, 'opaque synthetic schema'));
}
function nativeFamily(nodeId, family, subtype, affType, ...ports) {
  const generic = header(10001, 22000, family);
  const info = Buffer.concat([msg(1, generic), num(2, subtype), num(3, 1), msg(100, num(1, ids.structure))]);
  return {node: msg(3, num(1, nodeId), msg(2, generic), ...ports, msg(10, info)),
    aff: msg(7, msg(1, info), msg(2, num(1, affType)), schema(family))};
}
function role(nodeId, family, ...ports) {
  const h = header(10001, 22001, family);
  return msg(3, num(1, nodeId), msg(2, h), msg(3, h), ...ports);
}

function witnessBody(ambiguous, badAffiliation, foreignId, scalarCollision, assembleWitnessEdge) {
  const pairs = [
    nativeFamily(91, 50, 175, 23, pin(3, 0, 1, link(90)), pin(3, 1, 6, alias), pin(4, 0, 26, composite(26, 22))),
    nativeFamily(92, 142, 10, 79, pin(3, 0, 26, composite(26, 10), link(91))),
    nativeFamily(93, 128, 10, 73, pin(3, 0, 26, composite(26, 10), link(91)), pin(3, 1, 3, msg(3, num(1, 2), msg(102))),
      pin(4, 0, 25, composite(25, 10))),
    nativeFamily(95, 169, 10, 47, ...Array.from({length: 100}, (_, i) =>
      pin(3, i + 1, 25, composite(25, 10), ...(i === 0 ? [link(94)] : []))), pin(4, 0, 26, composite(26, 10))),
    nativeFamily(96, 22, 175, 27, pin(3, 0, 1, link(90)), pin(3, 1, 6, alias), pin(3, 2, 26, composite(26, 22), link(95))),
  ];
  if (badAffiliation) {
    pairs[0].aff = msg(7, replace(one(pairs[0].aff, 7), 3, 2, one(schema(50, ids.structure + 1), 3)));
  }
  if (scalarCollision) {
    pairs[0].aff = msg(7, replace(one(pairs[0].aff, 7), 3, 2, one(schema(50, ids.structure, true), 3)));
  }
  if (foreignId) {
    const aff = one(pairs[0].aff, 7);
    pairs[0].aff = msg(7, replace(aff, 3, 2, Buffer.concat([one(aff, 3), num(1900, foreignId)])));
  }
  return Buffer.concat([msg(1, header(10000, 21001, ids.witness)), text(2, 'Synthetic Witness'),
    role(90, 71), ...pairs.map(({node}) => node),
    role(94, ids.assemble, pin(3, 0, 3, msg(3, num(1, 2), msg(102, num(1, 101))),
      ...(assembleWitnessEdge ? [link(9)] : []))),
    role(97, ids.split, pin(3, 0, 25, link(93))), ...pairs.map(({aff}) => aff),
    ...(ambiguous ? [nativeFamily(98, 50, 175, 23, pin(4, 0, 26, composite(26, 22))).node] : []),
  ]);
}

export function syntheticSaveBuild({ambiguous = false, badAffiliation = false, occupied = false, mounted = true,
  completeRoles = false, foreignId, entityId, scalarCollision = false, assembleWitnessEdge = false} = {}) {
  const seed = nativeSaveConfigFixture({editorVersion: 'CNRELWin7.2.0', readableTemplate: true, integerStructure: true,
    boundTemplate: true, templateEnabled: true});
  const root = container(seed);
  const augment = entry => {
    if (entry.id !== 2) return entry.raw;
    const body = one(entry.data, 1);
    const roleId = Number(one(one(one(body, 4), 1), 5, 0));
    if (![ids.assemble, ids.split].includes(roleId)) return entry.raw;
    const input = roleId === ids.assemble;
    const scalar = msg(input ? 102 : 103, text(1, 'value'), msg(3, ref(input ? 3 : 4)), msg(4, num(1, 2), num(3, 3), num(4, 3)));
    return msg(2, msg(1, body, scalar));
  };
  const base = fields(one(root, 10)).map(augment);
  const roles = base.map(bytes => fields(bytes)[0]).filter(part => part.id === 2).slice(0, 2);
  const extraRoles = completeRoles ? [20001, 20002, 20007].flatMap((context, contextIndex) =>
    roles.map((part, roleIndex) => {
      const body = one(part.data, 1), head = one(one(body, 4), 1);
      const next = replace(replace(head, 2, 0, context), 5, 0, ids.split + 10 + contextIndex * 2 + roleIndex);
      return msg(2, msg(1, replace(body, 4, 2, replace(one(body, 4), 1, 2, next))));
    })) : [];
  const library = Buffer.concat([...base, ...extraRoles]);
  const empty = Buffer.concat([msg(1, header(10000, 21001, ids.target)), text(2, targetName),
    ...(occupied ? [msg(5, text(1, 'existing metadata'))] : [])]);
  const locator = id => msg(1, msg(1, num(1, 1), num(2, id), num(501, 20000)));
  const player = msg(4, msg(1, num(1, ids.player), num(2, 1000000),
    msg(7, num(1, 3), msg(13, locator(ids.witness), ...(mounted ? [locator(ids.target)] : [])))));
  const payload = Buffer.concat([replace(root, 10, 2, Buffer.concat([library, msg(1, msg(1, empty)),
    msg(1, msg(1, witnessBody(ambiguous, badAffiliation, foreignId, scalarCollision, assembleWitnessEdge)))])), player,
    ...(entityId ? [msg(5, msg(1, num(1, entityId)))] : [])]);
  return wrap(seed, payload);
}

export function crossLevelSaveBuild({targetLength = 1, witnessLength = 2, ...witnessOptions} = {}) {
  const witnessLevelIdentity = String(Number(ids.level) + 1);
  const level = (bytes, id, length) => {
    const root = container(bytes), save = one(root, 31), record = one(save, 1), template = one(record, 2);
    const slot = replace(one(template, 2), 3, 0, length);
    const next = replace(save, 1, 2, replace(record, 2, 2, replace(template, 2, 2, slot)));
    return wrap(bytes, replace(replace(root, 1, 0, id), 31, 2, next));
  };
  const target = level(syntheticSaveBuild({completeRoles: true}), ids.level, targetLength);
  const witness = level(syntheticSaveBuild({completeRoles: true, entityId: ids.structure, ...witnessOptions}),
    witnessLevelIdentity, witnessLength);
  return {target, witness, witnessLevelIdentity};
}

export function stockSaveBuild({guarded = true, leaked = false, guardLiteral = 0, token} = {}) {
  const literal = (type, value) => ({type, value});
  const data = (node_id, index, type) => ({type: 'conn', value: {node_id, index, type}});
  const ir = {ir_version: 1, ir_type: 'node_graph', graph: {type: 'server', mode: 'beyond', sub_type: 'entity', id: ids.target, name: targetName},
    variables: [], nodes: [
      {id: 1, type: 'when_ui_control_group_is_triggered', next: [3]},
      {id: 3, type: 'set_custom_variable', args: [data(1, 0, 'entity'), literal('str', nativeSaveBuildMarkers.write),
        data(2, 0, 'int_list'), literal('bool', false)], next: [guarded ? 7 : 10]},
      ...(guarded ? [{id: 7, type: 'double_branch', args: [data(6, 0, 'bool')], next: [{node_id: 10, source_index: 0}]}] : []),
      {id: 10, type: 'print_string', args: [data(9, 0, 'str')], ...(leaked ? {next: [11]} : {})},
      ...(leaked ? [{id: 11, type: 'print_string', args: [literal('str', nativeSaveBuildMarkers.read)]}] : []),
      {id: 2, type: 'assembly_list', args: [token === undefined ? data(1, 3, 'int') : literal('int', token)]},
      {id: 4, type: 'get_custom_variable', args: [data(1, 0, 'entity'), literal('str', nativeSaveBuildMarkers.read)]},
      {id: 5, type: 'get_list_length', args: [data(4, 0, 'int_list')]},
      ...(guarded ? [{id: 6, type: 'greater_than', args: [data(5, 0, 'int'), literal('int', 0)]}] : []),
      {id: 8, type: 'get_corresponding_value_from_list', args: [data(4, 0, 'int_list'), literal('int', 0)]},
      ...(!guarded ? [{id: 12, type: 'addition', args: [data(5, 0, 'int'), data(8, 0, 'int')]}] : []),
      {id: 9, type: 'data_type_conversion_str', args: [data(guarded ? 8 : 12, 0, 'int')]},
    ]};
  const stock = structuredClone(ir);
  if (guarded) stock.nodes.find(node => node.id === 6).args[1].value = guardLiteral;
  const compiledGia = Buffer.from(irToGia(stock, {protoPath: asset}));
  return {compiledGia, compiledIr: Buffer.from(JSON.stringify([ir]))};
}
