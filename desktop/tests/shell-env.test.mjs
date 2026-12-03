import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { mergeShellEnv, resolveShellEnv } = createRequire(import.meta.url)('../shell-env.cjs')

test('login paths come first, preserving existing variables and disregarding shell-only settings', () => {
  const env = mergeShellEnv({ PATH: '/usr/bin:/opt/bin', EDITOR: 'vi' }, {
    PATH: '/opt/bin:/brew/bin', EDITOR: 'nano', LANG: 'en_US.UTF-8',
    NODE_OPTIONS: '--inspect', ELECTRON_RUN_AS_NODE: '1', PWD: '/', SHLVL: '2', AIVORY_AGENT_HOST: '1', PI_OFFLINE: '1',
  })
  assert.deepEqual(env, { PATH: '/opt/bin:/brew/bin:/usr/bin', EDITOR: 'vi', LANG: 'en_US.UTF-8' })
})

test('a real login shell returns its environment through the marker', { skip: process.platform === 'win32' }, async () => {
  const current = { ...process.env, SHELL: '/bin/bash', BASH_ENV: '', AIVORY_TEST_SHELL_ENV: 'existing' }
  const env = await resolveShellEnv({ current, exists: () => { throw new Error('unexpected fallback') } })
  assert.ok(env.PATH)
  assert.equal(env.AIVORY_TEST_SHELL_ENV, 'existing')
})

test('shell failure falls back to existing tool directories and bounds the attempt', async () => {
  const env = await resolveShellEnv({
    current: { SHELL: '/bin/test', PATH: '/usr/bin' }, platform: 'darwin', home: '/test',
    run: async (shell, args, options) => {
      assert.equal(shell, '/bin/test')
      assert.equal(args[0], '-ilc')
      assert.equal(options.timeout, 10_000)
      return { stdout: 'login banner without environment' }
    },
    exists: (dir) => ['/opt/homebrew/bin', '/test/.cargo/bin'].includes(dir),
  })
  assert.equal(env.PATH, '/usr/bin:/opt/homebrew/bin:/test/.cargo/bin')
})
