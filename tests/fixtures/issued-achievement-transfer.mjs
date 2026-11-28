import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {field, wrap} from '../../src/scene/wire.mjs';

const seed = fs.readFileSync(new URL('./editor-2026-11-18-terrain-sample.gil', import.meta.url));
const message = (tag, ...value) => field(tag, 2, Buffer.concat(value));
const number = (tag, value) => field(tag, 0, value);
const text = (tag, value) => field(tag, 2, Buffer.from(value));
export const issuedOrdinary = (serial, ...extra) => message(4, number(1, serial), text(2, '默认成就'), number(6, 10), ...extra);

export function writeIssuedFixture(directory, name, root) {
  const mapPath = path.join(directory, `${name}.gil`);
  const bytes = wrap(seed, root);
  fs.writeFileSync(mapPath, bytes, {flag: 'wx'});
  return {mapPath, sha256: createHash('sha256').update(bytes).digest('hex'), bytes};
}

export function makeIssuedAchievementFixture(directory) {
  const reservedRecord = message(4, number(1, 2), text(2, '已有成就'), number(3, 1), number(6, 2));
  function root(after) {
    return Buffer.concat([
      number(1, 1073742891), text(2, 'issued-transfer-fixture'), message(10, text(20, 'unrelated graph field')),
      message(21, field(1, 2, Buffer.from([24, 95, 92, 83]))),
      message(25, message(2, text(15, 'opaque peripheral')),
        message(3, number(2, 1), text(3, '默认极致成就'), reservedRecord, ...(after ? [issuedOrdinary(7)] : []), number(5, 1), number(6, 1))),
      message(29, text(1, 'CNRELWin7.2.0')),
      message(46, ...[after ? 8 : 7, 6, 5, 4, 3].map(value => message(1, number(1, value), number(2, 987654321)))),
    ]);
  }
  const before = writeIssuedFixture(directory, 'before', root(false));
  const after = writeIssuedFixture(directory, 'after', root(true));
  const args = {mapPath: before.mapPath, sourceSha256: before.sha256, levelIdentity: '1073742891', serials: [7],
    witnessBefore: {mapPath: before.mapPath, sha256: before.sha256}, witnessAfter: {mapPath: after.mapPath, sha256: after.sha256},
    testCopyConfirmed: true};
  return {args, before, after, workspace: directory};
}
