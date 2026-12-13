import test from 'node:test'
import assert from 'node:assert/strict'
import { lockToHandPick } from '../src/core/hand-pick'

const chain = ['apinex:free/qwen-3.8-max', 'openrouter:nvidia/nemotron-3.5-super-vl:free', 'other:x']

test('hand-pick: a model picked from the list runs alone (no fallback chain)', () => {
  const r = lockToHandPick(chain, { executor: 'auto', modeKind: 'model', modeId: chain[0], orchestratorOn: false })
  assert.deepEqual(r, [chain[0]])
})

test('hand-pick: executor chosen in roles under auto mode also runs alone', () => {
  const r = lockToHandPick(chain, { executor: chain[0], modeKind: 'auto', orchestratorOn: false })
  assert.deepEqual(r, [chain[0]])
})

test('hand-pick: orchestrator on, auto executor, or a pick outside the list leave the chain untouched', () => {
  assert.equal(lockToHandPick(chain, { executor: 'auto', modeKind: 'model', modeId: chain[0], orchestratorOn: true }), null)
  assert.equal(lockToHandPick(chain, { executor: 'auto', modeKind: 'auto', orchestratorOn: false }), null)
  assert.equal(lockToHandPick(chain, { executor: 'auto', modeKind: 'model', modeId: 'nope', orchestratorOn: false }), null)
})