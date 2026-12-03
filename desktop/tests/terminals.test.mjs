import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { TerminalRegistry, REPLAY_BYTES } from '../agent/terminals.mjs'

function fakePty() {
  const calls = []
  return {
    calls, pid: 42,
    onData(listener) { this.data = listener },
    onExit(listener) { this.exit = listener },
    pause() { calls.push('pause') },
    resume() { calls.push('resume') },
    write(data) { calls.push(data) },
    resize(...size) { calls.push(size) },
    kill() { this.exit({ exitCode: 0 }) },
  }
}

test('terminals are scoped to their session, batch output and replay a bounded UTF-8 tail', async () => {
  const pty = fakePty()
  const events = []
  const registry = new TerminalRegistry((event, data) => events.push({ event, data }), {
    platform: 'darwin', env: { SHELL: '/bin/zsh', PATH: '/custom', AIVORY_AGENT_DIR: '/private', PI_OFFLINE: '1' },
    spawn(shell, args, { cwd, env }) {
      assert.equal(shell, '/bin/zsh')
      assert.deepEqual(args, ['-l'])
      assert.equal(cwd, '/work')
      assert.deepEqual(env, { SHELL: '/bin/zsh', PATH: '/custom', TERM: 'xterm-256color', COLORTERM: 'truecolor' })
      return pty
    },
    terminate: async (child) => { assert.equal(child, pty) },
  })
  const { id } = registry.create('s', '/work', {})
  assert.equal(registry.running, true)
  assert.throws(() => registry.attach('other', id), { code: 'terminal_not_found' })
  registry.input('s', id, 'test')
  registry.resize('s', id, 100, 30)
  pty.data('a')
  pty.data('b')
  assert.equal(events.length, 0)
  await delay(30)
  assert.equal(events[0].data.data, 'ab')
  pty.data('你'.repeat(REPLAY_BYTES))
  assert.equal(pty.calls.at(-1), 'pause')
  const snapshot = registry.attach('s', id)
  assert.equal(snapshot.seq, 2)
  assert.ok(Buffer.byteLength(snapshot.data) <= REPLAY_BYTES)
  assert.match(snapshot.data, /^你+$/)
  assert.equal(pty.calls.at(-1), 'resume')
  await registry.close('s', id)
  assert.equal(events.at(-1).event, 'terminal.exit')
  assert.equal(registry.running, false)
  assert.deepEqual(registry.list('s'), [])
})

test('terminal counts are bounded per session and globally', async () => {
  const registry = new TerminalRegistry(() => {}, { spawn: fakePty, terminate: async () => {} })
  for (let session = 0; session < 4; session++) {
    for (let index = 0; index < 8; index++) registry.create(String(session), '/work', {})
    assert.throws(() => registry.create(String(session), '/work', {}), { code: 'terminal_limit' })
  }
  assert.throws(() => registry.create('fifth', '/work', {}), { code: 'terminal_limit' })
  await registry.dispose()
})

test('node-pty launches the real login shell and returns output', { skip: process.platform === 'win32', timeout: 8000 }, async (t) => {
  let stop
  const exited = new Promise((resolve) => { stop = resolve })
  const registry = new TerminalRegistry((event) => { if (event === 'terminal.exit') stop() },
    { env: { ...process.env, SHELL: '/bin/sh' } })
  t.after(() => registry.dispose())
  const { id } = registry.create('s', process.cwd(), {})
  registry.input('s', id, "printf 'pty-%s\\n' ok; exit\r")
  await exited
  assert.match(registry.attach('s', id).data, /pty-ok/)
})
