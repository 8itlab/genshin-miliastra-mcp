import {container, field, fields, one, replace, wrap} from '../../src/scene/wire.mjs';
import {nativeSaveConfigFixture} from './native-save-config.mjs';

// Synthetic config mutations for rejecting or classifying wire deltas. They are not editor evidence.
export const defaultUpgradeMembers = [{id: 1, name: 'value', type: 3}];
const num = (tag, value) => field(tag, 0, value);
const msg = (tag, ...parts) => field(tag, 2, Buffer.concat(parts));
const text = (tag, value) => field(tag, 2, Buffer.from(value));
function newMember({id, name, type = 3, value = 0, extra = false}) {
  const setting = type === 3 ? 13 : type === 4 ? 14 : 16;
  return msg(3, msg(1, num(1, type), msg(2)), msg(3, num(1, type), msg(2, num(1, type), msg(2)),
    msg(setting, ...(type === 6 ? [text(1, String(value))] : value ? [num(1, value)] : []))), text(5, name),
  text(501, name), num(502, type), num(503, id), ...(extra ? [num(900, 12)] : []));
}

export function nativeSaveUpgradeFixture({outerLength = 1, templateEnabled = true, readableTemplate = true,
  opaqueTemplate = false, boundTemplate = true, members = defaultUpgradeMembers, renameTemplate = false,
  multiSlot = false, drift = false, rootPayload = false, explicitOff = false, noStructure = false,
  mapId = 1073742001} = {}) {
  const seed = nativeSaveConfigFixture({editorVersion: 'CNRELWin7.2.0', integerStructure: true, readableTemplate,
    opaqueTemplate, templateEnabled, boundTemplate, outerLength});
  let payload = replace(container(seed), 1, 0, mapId), library = one(payload, 10);
  const structure = one(library, 6);
  for (const side of [1, 2]) {
    const mirror = one(structure, side);
    const next = Buffer.concat(fields(mirror).flatMap(part => {
      if (part.id === 3) return members.map(newMember);
      if (part.id === 503) return [num(502, 1), part.raw];
      return [part.raw];
    }));
    library = replace(library, 6, 2, replace(one(library, 6), side, 2, next));
  }
  library = replace(library, 6, 2, Buffer.concat([replace(one(library, 6), 4, 0, members.length), num(5, 1),
    ...(drift ? [num(880, 1)] : [])]));
  if (noStructure) {
    library = Buffer.alloc(0);
    const registry = Buffer.concat(fields(one(payload, 6)).map(part => one(part.data, 1, 0) === 33n
      ? msg(1, num(1, 33), msg(3)) : part.raw));
    payload = replace(payload, 6, 2, registry);
  }
  payload = replace(payload, 10, 2, library);
  if (readableTemplate && !opaqueTemplate && (renameTemplate || multiSlot || explicitOff)) {
    const save = one(payload, 31), record = one(save, 1);
    let body = one(record, 2);
    if (explicitOff) body = replace(body, 1, 0, 0);
    if (renameTemplate) body = replace(body, 501, 2, Buffer.from('Other template'));
    if (multiSlot) body = Buffer.concat([body, msg(2, num(1, 2), msg(2, num(1, 1), num(2, 1077936138)),
      num(3, 1), text(4, '1_chip_2'))]);
    payload = replace(payload, 31, 2, replace(save, 1, 2, replace(record, 2, 2, body)));
  }
  if (rootPayload) payload = Buffer.concat([payload, text(1999, 'another achievement or graph snapshot')]);
  return wrap(seed, payload);
}
