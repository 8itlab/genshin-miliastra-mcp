import fs from 'node:fs';
import {z} from 'zod';
import {fail, sha} from '../adapter.mjs';
import {publishVerifiedSaveCopy} from './save-copy.mjs';
import {inspectSaveConfigBytes} from './save-config.mjs';
import {container, field, fields, one, replace, wrap} from './wire.mjs';

const version = 'CNRELWin7.2.0';
const checksum = z.string().regex(/^[a-f0-9]{64}$/);
const utf8 = new TextDecoder('utf-8', {fatal: true});
const empty = Buffer.alloc(0);
export const copyNativeSaveGraphSchema = z.object({
  mapPath: z.string().min(1),
  witnessMapPath: z.string().min(1),
  sourceSha256: checksum,
  witnessSha256: checksum,
  levelIdentity: z.string().regex(/^[1-9]\d*$/),
  graphId: z.number().int().positive().max(0xffffffff),
  testCopyConfirmed: z.literal(true),
  outputName: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/).optional(),
}).strict();

// Shared by graph compilation to resolve an existing slot without changing its context.
export {graphSlot, playerTemplateOf, readLevel, verifyNativeContext};

function messages(bytes, id) {
  return fields(bytes).filter(part => part.id === id).map(part => {
    if (part.wire !== 2) throw new Error(`Expected message field ${id}.`);
    return part.data;
  });
}

function hasNumber(bytes, id, value) {
  const match = fields(bytes).filter(part => part.id === id);
  return match.length === 1 && match[0].wire === 0 && match[0].value === value;
}

function readLevel(bytes) {
  const payload = container(bytes);
  if (bytes.readUInt32BE(4) !== 1 || bytes.readUInt32BE(12) !== 2 ||
      utf8.decode(one(one(payload, 29), 1)) !== version) {
    throw new Error('Expected a schema 1 CNRELWin7.2.0 level GIL.');
  }
  return {payload, levelIdentity: String(one(payload, 1, 0))};
}

function readSource(mapPath, expectedSha256, role) {
  let bytes;
  try {
    bytes = fs.readFileSync(mapPath);
  } catch (error) {
    fail('INVALID_MAP_PATH', 'Could not read the GIL source.', {role, mapPath, cause: error.code});
  }
  const sourceSha256 = sha(bytes);
  if (sourceSha256 !== expectedSha256) {
    fail('NATIVE_SAVE_GRAPH_SOURCE_CHANGED', 'The GIL hash differs from the declared source revision.', {role, sourceSha256});
  }
  try {
    return {bytes, ...readLevel(bytes)};
  } catch (error) {
    fail('NATIVE_SAVE_GRAPH_UNSUPPORTED', 'Cannot verify the GIL level format.', {role, reason: error.message});
  }
}

function replaceAt(parts, index, data) {
  return Buffer.concat(parts.map((part, i) => i === index ? field(part.id, 2, data) : part.raw));
}

function graphSlot(payload, graphId) {
  try {
    const library = fields(one(payload, 10));
    const matches = [];
    for (const [groupIndex, item] of library.entries()) {
      if (item.id !== 1) continue;
      const group = fields(item.data);
      for (const [graphIndex, cell] of group.entries()) {
        if (cell.id !== 1) continue;
        const header = one(cell.data, 1);
        if (one(header, 5, 0) !== BigInt(graphId)) continue;
        const name = one(cell.data, 2);
        if (!utf8.decode(name) || one(header, 1, 0) !== 10000n ||
            one(header, 2, 0) !== 20000n || one(header, 3, 0) !== 21001n) {
          throw new Error('Expected a named server entity graph.');
        }
        matches.push({bytes: cell.data, header, name, withGraph(next) {
          return replace(payload, 10, 2, replaceAt(library, groupIndex, replaceAt(group, graphIndex, next)));
        }});
      }
    }
    if (matches.length !== 1) throw new Error('Expected one graph with the declared graph ID.');
    return matches[0];
  } catch (error) {
    fail('NATIVE_SAVE_GRAPH_GRAPH_MISMATCH', 'Cannot verify the target graph slot.', {graphId, reason: error.message});
  }
}

// These two varints changed in the first f46 record across the official graph-only saves.
// The candidate keeps the target's entire f46. All other context must agree byte for byte.
function normalizedContext(payload) {
  const review = fields(one(payload, 46));
  if (review[0]?.id !== 1 || review[0].wire !== 2) throw new Error('Unrecognized f46.');
  const pair = fields(review[0].data);
  if (pair.length !== 2 || pair[0].id !== 1 || pair[1].id !== 2 || pair.some(part => part.wire !== 0)) {
    throw new Error('Unrecognized f46 first record.');
  }
  return replace(payload, 46, 2, replaceAt(review, 0, empty));
}

function sameContext(target, witness) {
  if (target.equals(witness)) return true;
  try {
    return normalizedContext(target).equals(normalizedContext(witness));
  } catch {
    return false;
  }
}

function playerTemplateOf(payload, graphId) {
  const templates = messages(one(payload, 4), 1);
  const target = BigInt(graphId);
  const matches = [];
  for (const entry of templates) {
    for (const component of messages(entry, 7)) {
      const bodies = messages(component, 13);
      for (const mount of bodies.flatMap(body => messages(body, 1).flatMap(group => messages(group, 1)))) {
        // Select every locator that mentions the target before checking for singular fields.
        if (!fields(mount).some(part => part.id === 2 && part.wire === 0 && part.value === target)) continue;
        if (one(mount, 2, 0) !== target || one(mount, 1, 0) !== 1n || one(mount, 501, 0) !== 20000n ||
            bodies.length !== 1 || one(component, 1, 0) !== 3n || one(entry, 2, 0) !== 1000000n) {
          throw new Error('Unexpected player mount.');
        }
        const id = one(entry, 1, 0);
        if (id < 1n || id > 0xffffffffn) throw new Error('Unexpected player template ID.');
        matches.push(Number(id));
      }
    }
  }
  if (matches.length !== 1 || !matches[0]) throw new Error('Expected exactly one enabled player-template mount.');
  return matches[0];
}

function verifyNativeContext(target, witnessGraph, mapPath, graphId) {
  try {
    const config = inspectSaveConfigBytes(mapPath, target.bytes);
    const template = config.templates[0], entry = template?.entries?.[0];
    const structure = config.structures.find(row => row.structId === entry?.structId);
    const roles = structure?.nodeReferencesByGraphType[20000];
    if (config.issues.length || config.templateStatus !== 'observed' || config.structureStatus !== 'observed' ||
        config.templates.length !== 1 || template.libraryRegistered !== true || template.enabled !== true ||
        template.entries?.length !== 1 || structure?.libraryRegistered !== true ||
        !['assemble', 'split', 'modify'].every(role => roles?.[role]?.length === 1)) {
      throw new Error('Expected a known enabled template, one bound registered slot and server structure definitions.');
    }
    const playerTemplateId = playerTemplateOf(target.payload, graphId);
    const affiliations = messages(witnessGraph, 7);
    if (!affiliations.length) throw new Error('The witness graph has no native affiliations.');
    const nodes = messages(witnessGraph, 3);
    for (const affiliation of affiliations) {
      const info = one(affiliation, 1), source = one(info, 1);
      if (one(one(info, 100), 1, 0) !== BigInt(entry.structId) || !one(affiliation, 3).length ||
          !nodes.some(node => messages(node, 10).some(usage => usage.equals(info)) &&
            one(node, 2).equals(source) && messages(node, 4).some(pin => hasNumber(pin, 4, 26n)))) {
        throw new Error('The witness affiliation is not tied to an observed native structure-list node.');
      }
    }
    return {templateId: template.templateId, structId: entry.structId, playerTemplateId};
  } catch (error) {
    fail('NATIVE_SAVE_GRAPH_UNSUPPORTED', 'Cannot verify the native graph registration and player binding.', {reason: error.message});
  }
}

export function copyNativeSaveGraph(args, workspace) {
  const parsed = copyNativeSaveGraphSchema.safeParse(args);
  if (!parsed.success) fail('INVALID_ARGUMENT', 'Invalid native save graph copy arguments.', {issues: parsed.error.issues});
  const {mapPath, witnessMapPath, sourceSha256, witnessSha256, levelIdentity, graphId, outputName} = parsed.data;
  const target = readSource(mapPath, sourceSha256, 'target'), witness = readSource(witnessMapPath, witnessSha256, 'witness');
  if (target.levelIdentity !== levelIdentity || witness.levelIdentity !== levelIdentity) {
    fail('NATIVE_SAVE_GRAPH_LEVEL_MISMATCH', 'The target and witness must share the declared embedded level identity.', {
      targetLevelIdentity: target.levelIdentity, witnessLevelIdentity: witness.levelIdentity,
    });
  }
  const targetSlot = graphSlot(target.payload, graphId), witnessSlot = graphSlot(witness.payload, graphId);
  if (!targetSlot.header.equals(witnessSlot.header) || !targetSlot.name.equals(witnessSlot.name)) {
    fail('NATIVE_SAVE_GRAPH_GRAPH_MISMATCH', 'The target and witness graph headers and names differ.', {graphId});
  }
  const targetContext = targetSlot.withGraph(empty);
  if (!sameContext(targetContext, witnessSlot.withGraph(empty))) {
    fail('NATIVE_SAVE_GRAPH_CONTEXT_MISMATCH', 'The target and witness level context differs outside the selected graph.');
  }
  const binding = verifyNativeContext(target, witnessSlot.bytes, mapPath, graphId);
  const candidate = wrap(target.bytes, targetSlot.withGraph(witnessSlot.bytes));
  const outputSha256 = sha(candidate), graphSha256 = sha(witnessSlot.bytes);
  return publishVerifiedSaveCopy({
    workspace, outputName, bytes: candidate, outputSha256, basename: 'native-save-graph', errorPrefix: 'NATIVE_SAVE_GRAPH',
    verify(output, staged) {
      if (fs.existsSync(output)) {
        const real = fs.realpathSync.native(output);
        if ([mapPath, witnessMapPath].some(input => fs.realpathSync.native(input) === real)) {
          fail('NATIVE_SAVE_GRAPH_OUTPUT_CONFLICT', 'The GIL output must be separate from both inputs.', {mapPath: output});
        }
      }
      const readback = readLevel(staged), graph = graphSlot(readback.payload, graphId);
      if (sha(staged) !== outputSha256 || readback.levelIdentity !== levelIdentity ||
          !graph.bytes.equals(witnessSlot.bytes) || !graph.withGraph(empty).equals(targetContext)) {
        fail('NATIVE_SAVE_GRAPH_READBACK_MISMATCH', 'The staged GIL differs from the expected graph or target context.');
      }
      return {mapPath: output, sourceSha256, witnessSha256, outputSha256, levelIdentity, editorVersion: version,
        graphId, graphName: utf8.decode(graph.name), graphSha256, ...binding, changed: !candidate.equals(target.bytes),
        verification: {status: 'static-readback-verified', officialImport: 'unknown', runtime: 'unknown', persistence: 'unknown'}};
    },
  });
}
