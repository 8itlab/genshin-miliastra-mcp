import assert from 'node:assert/strict';
import fs from 'node:fs';
import {test} from 'node:test';
import {buildFile} from 'genshin-ts/injector/binary';
import {loadGiaProto} from 'genshin-ts/injector/proto';
import {sha} from '../src/adapter.mjs';
import {
  achievementGraphBindingsSchema, prepareAchievementGraphBindings, verifyAchievementGraphBindings
} from '../src/scene/achievement-graph-bindings.mjs';
import {achievementApplySchema, inspectAchievementBytes} from '../src/scene/achievements.mjs';
import {container, field, fields, one, replace, wrap} from '../src/scene/wire.mjs';
import {issuedOrdinary} from './fixtures/issued-achievement-transfer.mjs';

const fixture = new URL('./fixtures/editor-2026-11-18-terrain-sample.gil', import.meta.url);
const baseline = fs.readFileSync(fixture);
const info = inspectAchievementBytes(fixture.pathname, baseline);
const graphId = 1073741825;
const graphId2 = graphId + 1;
const {rootMessage, nodeGraphMessage} = loadGiaProto();

function addOrdinary(serial) {
  const root = container(baseline), peripheral = one(root, 25), domain = one(peripheral, 3);
  const withOrdinary = Buffer.concat([domain, issuedOrdinary(serial)]);
  return wrap(baseline, replace(root, 25, 2, replace(peripheral, 3, 2, withOrdinary)));
}

function mapping({mapBytes = baseline, serials = [{key: 'firstWin', serial: 2}]} = {}) {
  return {sourceSha256: sha(mapBytes), levelIdentity: info.levelIdentity, configVersion: 'test-v1', serials};
}

function prepare(graphs, bindings = mapping(), mapBytes = baseline) {
  return prepareAchievementGraphBindings({mapPath: fixture.pathname, mapBytes, mapping: bindings, graphs});
}

function code(call) {
  return [
    "import { g } from 'genshin-ts/runtime/core'",
    "g.server({ id: 1073741825, name: '_GSTS_ACH_BINDINGS' })",
    ".on('whenUiControlGroupIsTriggered', (event, f) => {",
    "  const player = event.eventSourceEntity",
    call, "})"
  ].join('\n');
}

function compiled(graphNodes, id = graphId, type = 20000) {
  const graph = {id:{class:10000,type,kind:21001,id}, name:'_GSTS_ACH_BINDINGS', nodes:graphNodes};
  const payload = rootMessage.encode({graph:{graph:{inner:{graph}}}}).finish();
  return Buffer.from(buildFile(payload, {schema: 1, headTag: 0x326, fileType: 3, tailTag: 0x679}));
}

function native(nodeId, serial, nodeIndex = 1) {
  const definition = {class:10001,type:20000,kind:22000,nodeId};
  return {nodeIndex, genericId:{...definition}, concreteId:{...definition}, pins:[{
    i1:{kind:3,index:1}, i2:{kind:3,index:1}, type:3,
    value:{class:2,alreadySetVal:true,itemType:{classBase:1},bInt:{val:serial}}
  }]};
}

function expect(code) {
  return {code};
}

test('lowers only the three stock ordinal arguments in TypeScript and uses mapped keys across the batch', () => {
  const mapBytes = addOrdinary(3);
  const binding = mapping({mapBytes, serials:[{key:'firstWin',serial:2},{key:'secondWin',serial:3}]});
  assert.equal(achievementGraphBindingsSchema, achievementApplySchema.shape.mapping);
  const first = {graphId, name:'_GSTS_ACH_BINDINGS', code:code([
    "  // achievementSerial('untouchedComment')",
    "  f.printString(\"achievementSerial('untouchedString')\")",
    "  if (f.queryIfAchievementIsCompleted(player, achievementSerial('firstWin'))) f.printString('complete')",
    "  f.changeAchievementProgressTally(player, achievementSerial('firstWin'), event.uiControlGroupIndex)"
  ].join('\n'))};
  const last = {graphId:graphId2, code:code("  f.setAchievementProgressTally(player, achievementSerial('secondWin'), 10n)")};
  const unbound = {graphId:graphId2+1, code:code("  f.printString('hello')")};
  const result = prepare([first,unbound,last],binding,mapBytes);
  assert.equal(result.sourceSha256,binding.sourceSha256);
  assert.equal(result.levelIdentity,binding.levelIdentity);
  assert.equal(result.configVersion,binding.configVersion);
  assert.equal(result.graphs[0].name,first.name);
  assert.match(result.graphs[0].code,/queryIfAchievementIsCompleted\(player, 2n\)/);
  assert.match(result.graphs[0].code,/changeAchievementProgressTally\(player, 2n, event\.uiControlGroupIndex\)/);
  assert.match(result.graphs[0].code,/achievementSerial\('untouchedComment'\)/);
  assert.match(result.graphs[0].code,/achievementSerial\('untouchedString'\)/);
  assert.deepEqual(result.graphs[0].bindings,[
    {key:'firstWin',serial:2,nodeId:644}, {key:'firstWin',serial:2,nodeId:646}
  ]);
  assert.deepEqual(result.graphs[1],{...unbound,bindings:[]});
  assert.match(result.graphs[2].code,/setAchievementProgressTally\(player, 3n, 10n\)/);
  assert.deepEqual(result.graphs[2].bindings,[{key:'secondWin',serial:3,nodeId:645}]);
  assert.match(first.code,/achievementSerial\('firstWin'\)/);
  assert.equal(sha(mapBytes),binding.sourceSha256);
});

test('requires the exact source, level, editor version, registration and pin integer range', () => {
  const graph = {graphId,code:code("  f.setAchievementProgressTally(player, achievementSerial('firstWin'), 2n)")};
  assert.throws(() => prepare([graph], {...mapping(),sourceSha256:'a'.repeat(64)}), expect('ACHIEVEMENT_SOURCE_CHANGED'));
  assert.throws(() => prepare([graph], {...mapping(),levelIdentity:'1'}), expect('ACHIEVEMENT_LEVEL_MISMATCH'));
  const root = container(baseline);
  const oldVersion = wrap(baseline, replace(root,29,2,field(1,2,Buffer.from('CNRELWin7.1.0'))));
  assert.throws(() => prepare([graph], mapping({mapBytes:oldVersion}),oldVersion), expect('ACHIEVEMENT_BINDING_UNSUPPORTED'));
  const absent = wrap(baseline, Buffer.concat(fields(root).filter(entry => entry.id!==25).map(entry => entry.raw)));
  assert.throws(() => prepare([graph], mapping({mapBytes:absent}),absent), expect('ACHIEVEMENT_BINDING_UNSUPPORTED'));
  assert.throws(() => prepare([graph], mapping({serials:[{key:'firstWin',serial:917}]})), expect('ACHIEVEMENT_BINDING_UNREGISTERED_SERIAL'));
  const large = addOrdinary(2147483648);
  const wide = mapping({mapBytes:large, serials:[{key:'firstWin',serial:2147483648}]});
  assert.equal(achievementApplySchema.shape.mapping.safeParse(wide).success,true);
  assert.throws(() => prepare([graph], wide, large), expect('ACHIEVEMENT_BINDING_SERIAL_RANGE'));
  const high = addOrdinary(2147483647);
  const highMapping = mapping({mapBytes:high, serials:[{key:'firstWin',serial:2147483647}]});
  assert.match(prepare([graph], highMapping, high).graphs[0].code,/2147483647n/);
});

test('refuses ambiguous, unknown, unused and unbound source uses before compilation', () => {
  const bind = fragment => ({graphId,code:code(fragment)});
  const used = bind("  f.setAchievementProgressTally(player, achievementSerial('firstWin'), 2n)");
  const absent = bind("  f.setAchievementProgressTally(player, achievementSerial('absent'), 2n)");
  assert.throws(() => prepare([absent]), expect('ACHIEVEMENT_BINDING_UNKNOWN_KEY'));
  assert.throws(() => prepare([bind("  f.printString('hello')")]), expect('ACHIEVEMENT_BINDING_UNUSED_KEY'));
  assert.throws(() => prepare([used], mapping({serials:[{key:'firstWin',serial:2},{key:'collision',serial:2}]})),
    expect('ACHIEVEMENT_BINDING_AMBIGUOUS'));
  const mapBytes = addOrdinary(3);
  assert.throws(() => prepare([used], mapping({mapBytes,serials:[{key:'firstWin',serial:2},{key:'firstWin',serial:3}]}),mapBytes),
    expect('ACHIEVEMENT_BINDING_AMBIGUOUS'));
  for (const operand of ['917n', 'event.uiControlGroupIndex', "achievementSerial('firstWin', 'absent')", 'achievementSerial(runtimeKey)']) {
    assert.throws(() => prepare([bind('  f.setAchievementProgressTally(player, '+operand+', 2n)')]),
      expect('ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED'), operand);
  }
  assert.throws(() => prepare([used,{graphId:graphId2,code:code("  f.printString(achievementSerial('firstWin'))")}]),
    expect('ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED'));
  assert.throws(() => prepare([used,used]), expect('ACHIEVEMENT_BINDING_DUPLICATE_GRAPH'));
  assert.throws(() => prepare([bind("  f.setAchievementProgressTally(...args, achievementSerial('firstWin'), 2n)")]),
    expect('ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED'));
  assert.throws(() => prepare([bind("  const raw = f.setAchievementProgressTally\n  raw(player, 2n, 2n)")]),
    expect('ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED'));
  assert.throws(() => prepare([bind("  const {setAchievementProgressTally:raw} = f\n  raw(player, 2n, 2n)")]),
    expect('ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED'));
  assert.throws(() => prepare([bind("  const achievementSerial = () => 917n\n"+used.code)]),
    expect('ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED'));
});

test('uses the lexical receiver parameter of a genuine Genshin-TS callback', () => {
  const authored = [
    "import { g as runtime } from 'genshin-ts/runtime/core'",
    "const graph = runtime.server({id:1073741825,name:'_GSTS_ACH_BINDINGS'})",
    "const sameGraph = graph.on('whenEntityIsCreated', (_event, discarded) => discarded.printString('ready'))",
    "const helper = {setAchievementProgressTally(_player:unknown, serial:bigint) { return serial }}",
    "sameGraph.onSignal('save', function (payload, api) {",
    "  const target = payload.eventSourceEntity",
    "  helper.setAchievementProgressTally(target, 917n)",
    "  const callbacks = [1].map(() => api.setAchievementProgressTally(target, achievementSerial('firstWin'), 2n))",
    "})"
  ].join('\n');
  const result = prepare([{graphId,code:authored}]).graphs[0];
  assert.match(result.code,/helper\.setAchievementProgressTally\(target, 917n\)/);
  assert.match(result.code,/api\.setAchievementProgressTally\(target, 2n, 2n\)/);
  assert.deepEqual(result.bindings,[{key:'firstWin',serial:2,nodeId:645}]);
});

test('rejects helper, shadowed and detached receivers even with a mapped named argument', () => {
  const marker = "setAchievementProgressTally(player, achievementSerial('firstWin'), 2n)";
  const helper = "const helper = {setAchievementProgressTally(_player:unknown, _serial:bigint, _count:bigint) {}}";
  const before = "import { g } from 'genshin-ts/runtime/core'\n";
  for (const authored of [
    code(helper+"\n  helper."+marker),
    code(helper+"\n  { const f = helper; f."+marker+" }"),
    code(helper+"\n  function local(f:typeof helper) { f."+marker+" }"),
    before+"const fake = {on(_name:string, _handler:unknown) {}}\n"+
      "fake.on('local', (event, f) => { const player = event.eventSourceEntity; f."+marker+" })",
    before+"function fakeGraph(g:unknown) { g.server({}).on('local', (event, f) => {"+
      " const player = event.eventSourceEntity; f."+marker+" }) }",
    before+"const graph = g.server({id:1073741825,name:'_GSTS_ACH_BINDINGS'})\n"+
      "const callback = (event, f) => { const player = event.eventSourceEntity; f."+marker+" }\n"+
      "graph.on('whenUiControlGroupIsTriggered', callback)",
    code("  const forwarded = f;\n  forwarded."+marker)
  ]) {
    assert.throws(() => prepare([{graphId,code:authored}]), expect('ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED'), authored);
  }
});

test('proves each compiled native ordinal using both actual pin coordinates, not node order', () => {
  const bindings = [
    {nodeId:644,key:'firstWin',serial:2},
    {nodeId:645,key:'secondWin',serial:3},
    {nodeId:646,key:'firstWin',serial:2},
    {nodeId:644,key:'firstWin',serial:2}
  ];
  const change = native(646,2,3);
  change.pins[0].value.itemType.type_server = {type:3};
  // Interest is the ordinal pin at 3:1, not the progress value at 3:2.
  change.pins.unshift({...native(646,917).pins[0],i1:{kind:3,index:2},i2:{kind:3,index:2}});
  const gia = compiled([native(645,3,2), change, native(644,2,1), native(644,2,4)]);
  const result = verifyAchievementGraphBindings({gia,graphId,bindings});
  assert.equal(result.graphId,graphId);
  assert.deepEqual(result.bindings,bindings);
  assert.deepEqual(result.nodes,[{nodeIndex:1,nodeId:644,serial:2},{nodeIndex:2,nodeId:645,serial:3},
    {nodeIndex:3,nodeId:646,serial:2},{nodeIndex:4,nodeId:644,serial:2}]);
  const decodedGraph = rootMessage.decode(container(gia)).graph.graph.inner.graph;
  const graphBytes = Buffer.from(nodeGraphMessage.encode(decodedGraph).finish());
  assert.deepEqual(verifyAchievementGraphBindings({graphBytes,graphId,bindings}),result);
  assert.deepEqual(verifyAchievementGraphBindings({gia:compiled([]),graphId,bindings:[]}).nodes,[]);
});

test('rejects malformed, wrong, connected, missing or unexpected compiled pin evidence', () => {
  const bindings = [{nodeId:644,key:'firstWin',serial:2}];
  function reject(node, mutate) {
    mutate?.(node);
    assert.throws(() => verifyAchievementGraphBindings({gia:compiled([node]),graphId,bindings}),
      expect('ACHIEVEMENT_BINDING_COMPILED_MISMATCH'));
  }
  reject(native(644,917));
  reject(native(645,2));
  reject(native(644,2), node => { node.concreteId.type = 20002; });
  reject(native(644,2), node => { node.pins[0].i2.index = 2; });
  reject(native(644,2), node => { node.pins[0].i2.nodeId = {id:1}; });
  reject(native(644,2), node => { node.pins[0].type = 4; });
  reject(native(644,2), node => { node.pins[0].value.class = 1; });
  reject(native(644,2), node => { node.pins[0].value.alreadySetVal = false; });
  reject(native(644,2), node => { node.pins[0].value.itemType.type_server = {type:4}; });
  reject(native(644,2), node => { node.pins[0].value.bId = {val:2}; });
  reject(native(644,2), node => { node.pins[0].connects = [{id:2,connect:{kind:4,index:0}}]; });
  reject(native(644,2), node => { node.pins.push({...node.pins[0]}); });
  for (const [gia, expected] of [[compiled([]), bindings], [compiled([native(644,2)]), []],
    [compiled([native(644,2)],graphId2), bindings], [compiled([native(644,2)],graphId,20002), bindings],
    [Buffer.from('bad'), bindings], [compiled([native(644,2),native(644,2,2)]), bindings]]) {
    assert.throws(() => verifyAchievementGraphBindings({gia,graphId,bindings:expected}),
      expect('ACHIEVEMENT_BINDING_COMPILED_MISMATCH'));
  }
});
