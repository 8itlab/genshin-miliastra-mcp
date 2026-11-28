import ts from 'typescript';
import {getGraphId, loadGiaGraph} from 'genshin-ts/injector/node_graph';
import {loadGiaProto} from 'genshin-ts/injector/proto';
import {fail} from '../adapter.mjs';
import {achievementMappingSchema, inspectAchievementBytes} from './achievements.mjs';
import {container} from './wire.mjs';

export const achievementGraphBindingsSchema = achievementMappingSchema;

const editorVersion = 'CNRELWin7.2.0';
const marker = 'achievementSerial';
const nodeIds = new Map([
  ['queryIfAchievementIsCompleted', 644],
  ['setAchievementProgressTally', 645],
  ['changeAchievementProgressTally', 646],
]);
const nativeNodeIds = new Set(nodeIds.values());
const serverGraphType = 20000;
const maxSerial = 0x7fffffff;
const validSerial = serial => Number.isInteger(serial) && serial > 0 && serial <= maxSerial;

function registeredBindings(mapPath, mapBytes, mapping) {
  const current = inspectAchievementBytes(mapPath, mapBytes);
  if (current.sourceSha256 !== mapping.sourceSha256) {
    fail('ACHIEVEMENT_SOURCE_CHANGED', 'The achievement bindings were established on a different GIL revision.',
      {sourceSha256: current.sourceSha256});
  }
  if (current.levelIdentity !== mapping.levelIdentity) {
    fail('ACHIEVEMENT_LEVEL_MISMATCH', 'The achievement bindings do not match the target GIL level identity.',
      {levelIdentity: current.levelIdentity});
  }
  if (current.editorVersion !== editorVersion || !current.configuration) {
    fail('ACHIEVEMENT_BINDING_UNSUPPORTED', 'Achievement graph bindings require the ordinary achievement domain in a CNRELWin7.2.0 GIL.',
      {editorVersion: current.editorVersion});
  }
  const registered = new Set(current.configuration.ordinary.map(row => row.serial));
  const serials = new Set();
  const byKey = new Map();
  for (const {key, serial} of mapping.serials) {
    if (!validSerial(serial)) {
      fail('ACHIEVEMENT_BINDING_SERIAL_RANGE', 'A bound achievement serial must fit a positive signed 32-bit node input.', {key, serial});
    }
    if (byKey.has(key) || serials.has(serial)) {
      fail('ACHIEVEMENT_BINDING_AMBIGUOUS', 'Each achievement business key and ordinary serial must be unique.', {key, serial});
    }
    if (!registered.has(serial)) {
      fail('ACHIEVEMENT_BINDING_UNREGISTERED_SERIAL', 'The target GIL has no registered ordinary achievement with this serial.', {key, serial});
    }
    byKey.set(key, serial);
    serials.add(serial);
  }
  return byKey;
}

function directMember(expression) {
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  if (ts.isElementAccessExpression(expression) && ts.isStringLiteral(expression.argumentExpression)) {
    return expression.argumentExpression.text;
  }
  return undefined;
}

const isEventMember = name => name === 'on' || name === 'onSignal';

function withoutParentheses(expression) {
  while (expression && ts.isParenthesizedExpression(expression)) expression = expression.expression;
  return expression;
}

function eventReceiverOf(ast) {
  // Bind the file's own symbols without following imports. The normal compiler
  // still type-checks the lowered source with the full genshin-ts package.
  const options = {noLib:true, noResolve:true};
  const host = {
    getSourceFile: name => name === ast.fileName ? ast : undefined,
    getDefaultLibFileName: () => '',
    writeFile() {},
    getCurrentDirectory: () => '',
    getCanonicalFileName: name => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: name => name === ast.fileName,
    readFile: name => name === ast.fileName ? ast.text : undefined,
  };
  let checker;
  function declarationOf(identifier) {
    if (!identifier || !ts.isIdentifier(identifier)) return undefined;
    checker ??= ts.createProgram([ast.fileName], options, host).getTypeChecker();
    const declarations = checker.getSymbolAtLocation(identifier)?.declarations;
    return declarations?.length === 1 ? declarations[0] : undefined;
  }

  function isRuntimeImport(identifier) {
    const specifier = declarationOf(identifier);
    if (!specifier || !ts.isImportSpecifier(specifier) || specifier.isTypeOnly ||
        (specifier.propertyName ?? specifier.name).text !== 'g') return false;
    const clause = specifier.parent.parent;
    const source = clause.parent.moduleSpecifier;
    return !clause.isTypeOnly && ts.isStringLiteral(source) && source.text === 'genshin-ts/runtime/core';
  }

  function isServerGraph(expression) {
    const visited = new Set();
    for (;;) {
      expression = withoutParentheses(expression);
      if (!expression || visited.has(expression)) return false;
      visited.add(expression);
      if (ts.isCallExpression(expression) && !expression.questionDotToken && !expression.expression.questionDotToken) {
        const member = directMember(expression.expression);
        if (member === 'server') return isRuntimeImport(expression.expression.expression);
        if (!isEventMember(member)) return false;
        expression = expression.expression.expression;
      } else {
        const declaration = declarationOf(expression);
        if (!declaration || !ts.isVariableDeclaration(declaration) || !(declaration.parent.flags & ts.NodeFlags.Const)) {
          return false;
        }
        expression = declaration.initializer;
      }
    }
  }

  return identifier => {
    const parameter = declarationOf(identifier);
    if (!parameter || !ts.isParameter(parameter) || parameter.dotDotDotToken || parameter.initializer) return false;
    let callback = parameter.parent;
    if ((!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) || callback.parameters[1] !== parameter) {
      return false;
    }
    while (ts.isParenthesizedExpression(callback.parent)) callback = callback.parent;
    const call = callback.parent;
    return ts.isCallExpression(call) && call.arguments[1] === callback && !call.questionDotToken &&
      !call.expression.questionDotToken && isEventMember(directMember(call.expression)) &&
      isServerGraph(call.expression.expression);
  };
}

function keyAtOrdinal(expression) {
  expression = withoutParentheses(expression);
  if (expression && ts.isCallExpression(expression) && !expression.questionDotToken &&
      ts.isIdentifier(expression.expression) && expression.expression.text === marker &&
      !expression.typeArguments?.length && expression.arguments.length === 1 &&
      ts.isStringLiteral(expression.arguments[0])) {
    return expression.arguments[0].text;
  }
  return undefined;
}

function prepareGraph(graph, byKey, used) {
  const ast = ts.createSourceFile('main.ts', graph.code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if (ast.parseDiagnostics.length) {
    const {messageText, start} = ast.parseDiagnostics[0];
    fail('ACHIEVEMENT_BINDING_SYNTAX', ts.flattenDiagnosticMessageText(messageText, '\n'),
      {graphId: graph.graphId, offset: start});
  }

  const bindings = [];
  const isEventReceiver = eventReceiverOf(ast);
  function diagnostic(code, message, node, details = {}) {
    const {line, character} = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    fail(code, message, {graphId: graph.graphId, line: line + 1, column: character + 1, ...details});
  }
  const transformed = ts.transform(ast, [context => root => {
    const {factory} = context;
    function visit(node) {
      if (ts.isCallExpression(node)) {
        const nodeId = nodeIds.get(directMember(node.expression));
        if (nodeId !== undefined && isEventReceiver(node.expression.expression)) {
          const ordinal = node.arguments[1];
          const key = keyAtOrdinal(ordinal);
          if (key === undefined || ts.isSpreadElement(node.arguments[0]) ||
              node.questionDotToken || node.expression.questionDotToken) {
            diagnostic('ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED',
              "Use achievementSerial('key') as the second argument of the stock achievement node.", ordinal ?? node);
          }
          if (!byKey.has(key)) {
            diagnostic('ACHIEVEMENT_BINDING_UNKNOWN_KEY',
              'This achievement business key does not appear in achievementBindings.', ordinal, {key});
          }
          const serial = byKey.get(key);
          used.add(key);
          bindings.push({key, serial, nodeId});
          const args = [...node.arguments];
          args[1] = factory.createBigIntLiteral(serial + 'n');
          const updated = factory.updateCallExpression(node, node.expression, node.typeArguments, args);
          return ts.visitEachChild(updated, visit, context);
        }
      }
      if (ts.isIdentifier(node) && node.text === marker) {
        diagnostic('ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED',
          'achievementSerial requires a direct stock achievement call on the server event callback parameter.', node);
      }
      const destructured = ts.isBindingElement(node) && (node.propertyName ?? node.name);
      if ((nodeIds.has(directMember(node)) && isEventReceiver(node.expression) &&
           !(ts.isCallExpression(node.parent) && node.parent.expression === node)) ||
          (destructured && (ts.isIdentifier(destructured) || ts.isStringLiteral(destructured)) &&
           nodeIds.has(destructured.text) && ts.isVariableDeclaration(node.parent.parent) &&
           isEventReceiver(node.parent.parent.initializer))) {
        diagnostic('ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED',
          'Call stock achievement nodes directly so their ordinal can be bound by key.', node);
      }
      return ts.visitEachChild(node, visit, context);
    }
    return ts.visitNode(root, visit);
  }]);
  try {
    const code = bindings.length ? ts.createPrinter().printFile(transformed.transformed[0]) : graph.code;
    return {...graph, code, bindings};
  } finally {
    transformed.dispose();
  }
}

function validatedSource({mapPath, mapBytes, mapping}) {
  const parsed = achievementGraphBindingsSchema.safeParse(mapping);
  if (!parsed.success) {
    fail('INVALID_ARGUMENT', 'Invalid achievement graph bindings.', {issues: parsed.error.issues});
  }
  return {mapping: parsed.data, byKey: registeredBindings(mapPath, mapBytes, parsed.data)};
}

export function validateAchievementGraphBindingsSource(source) {
  return validatedSource(source).mapping;
}

export function prepareAchievementGraphBindings({mapPath, mapBytes, mapping, graphs}) {
  const {mapping: validated, byKey} = validatedSource({mapPath, mapBytes, mapping});
  const {sourceSha256, levelIdentity, configVersion} = validated;
  const graphIds = new Set();
  for (const {graphId} of graphs) {
    if (graphIds.has(graphId)) {
      fail('ACHIEVEMENT_BINDING_DUPLICATE_GRAPH', 'Each graph ID may appear only once in an achievement-bound batch.', {graphId});
    }
    graphIds.add(graphId);
  }
  const used = new Set();
  const prepared = graphs.map(graph => prepareGraph(graph, byKey, used));
  const unused = [...byKey.keys()].filter(key => !used.has(key));
  if (unused.length) {
    fail('ACHIEVEMENT_BINDING_UNUSED_KEY', 'Every mapped achievement business key must be used in the submitted graphs.',
      {keys: unused});
  }
  return {graphs: prepared, sourceSha256, levelIdentity, configVersion, mapping: validated};
}

const ordinalCoordinate = coordinate => coordinate?.kind === 3 && coordinate.index === 1;
const serverOrdinalCoordinate = coordinate => ordinalCoordinate(coordinate) && !coordinate.nodeId;
const nativeDefinition = (definition, nodeId) => definition?.class === 10001 &&
  definition.type === serverGraphType && definition.kind === 22000 && definition.nodeId === nodeId;

function readNativeOrdinals(graph, mismatch) {
  const found = [];
  const indices = new Set();
  for (const node of graph.nodes ?? []) {
    const nodeId = node.genericId?.nodeId;
    if (!nativeNodeIds.has(nodeId) && !nativeNodeIds.has(node.concreteId?.nodeId)) continue;
    const nodeIndex = node.nodeIndex;
    const details = {nodeId, nodeIndex};
    if (graph.id?.type !== serverGraphType || !nativeNodeIds.has(nodeId) ||
        !nativeDefinition(node.genericId, nodeId) || !nativeDefinition(node.concreteId, nodeId) ||
        !Number.isInteger(nodeIndex) || nodeIndex < 1 || indices.has(nodeIndex)) {
      mismatch('The compiled achievement node does not match an observed server node definition.', details);
    }
    const pins = (node.pins ?? []).filter(pin => ordinalCoordinate(pin.i1) || ordinalCoordinate(pin.i2));
    const [pin] = pins;
    if (pins.length !== 1 || !serverOrdinalCoordinate(pin.i1) || !serverOrdinalCoordinate(pin.i2) ||
        pin.type !== 3 || pin.connects?.length || pin.clientExecNode || Object.hasOwn(pin, 'compositePinIndex')) {
      mismatch('The compiled achievement serial is not an unconnected integer input at pin 3:1.', details);
    }
    const value = pin.value;
    const serial = value?.bInt?.val;
    if (!validSerial(serial) || value.class !== 2 || value.alreadySetVal !== true ||
        value.itemType?.classBase !== 1 || (value.itemType.type_server && value.itemType.type_server.type !== 3) ||
        value.itemType.type_client || value.structInfo || value.clientInlineBinding ||
        Object.keys(value).filter(key => /^b[A-Z]/u.test(key)).length !== 1) {
      mismatch('The compiled achievement serial has no supported explicit integer value.', details);
    }
    found.push({...details, serial});
    indices.add(nodeIndex);
  }
  return found.sort((a, b) => a.nodeIndex - b.nodeIndex);
}

export function verifyAchievementGraphBindings({gia, graphBytes, graphId, bindings}) {
  const mismatch = (message, details = {}) => fail('ACHIEVEMENT_BINDING_COMPILED_MISMATCH', message, {graphId, ...details});
  let graph;
  try {
    const {rootMessage, nodeGraphMessage} = loadGiaProto();
    if (Buffer.isBuffer(gia) && graphBytes === undefined) {
      container(gia);
      if (gia.readUInt32BE(12) !== 3) throw new Error('Expected a GIA container.');
      graph = loadGiaGraph(gia, rootMessage, nodeGraphMessage);
    } else if (Buffer.isBuffer(graphBytes) && gia === undefined) {
      graph = nodeGraphMessage.decode(graphBytes);
    } else {
      throw new Error('Expected one compiled GIA or one raw GIL graph.');
    }
  } catch (error) {
    mismatch('The compiled achievement graph could not be decoded.', {reason: error.message});
  }
  if (getGraphId(graph) !== graphId) {
    mismatch('The compiled achievement graph ID does not match its requested target.', {actualGraphId: getGraphId(graph)});
  }

  const nodes = readNativeOrdinals(graph, mismatch);
  const expected = new Map();
  for (const {nodeId, serial} of bindings) {
    const pair = nodeId + ':' + serial;
    expected.set(pair, (expected.get(pair) ?? 0) + 1);
  }
  for (const {nodeIndex, nodeId, serial} of nodes) {
    const pair = nodeId + ':' + serial;
    const count = expected.get(pair);
    if (!count) {
      mismatch('The compiled graph contains an achievement call without a matching business key binding.',
        {nodeIndex, nodeId, serial});
    }
    if (count === 1) expected.delete(pair);
    else expected.set(pair, count - 1);
  }
  if (expected.size) {
    mismatch('The compiled graph is missing a bound achievement call.');
  }
  return {graphId, bindings, nodes};
}
