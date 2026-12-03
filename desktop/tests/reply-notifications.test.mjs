import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ReplyNotifications } from '../reply-notifications.cjs'

function fixture() {
  const notices = []
  const messages = []
  class Notification extends EventEmitter {
    static isSupported() { return true }
    constructor(options) { super(); this.options = options; notices.push(this) }
    show() { this.shown = true }
    close() { this.closed = true; this.emit('close') }
  }
  let focused = false
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => focused,
    webContents: Object.assign(new EventEmitter(), { send: (...args) => messages.push(args) }),
  })
  const manager = new ReplyNotifications({ Notification, window, activate: () => { focused = true; window.emit('focus') } })
  return { manager, window, notices, messages, focus: () => { focused = true } }
}
const payload = { userId: 'user-a', conversationId: 'chat-a', workspaceId: null, messageId: 'reply-a', title: 'Reply ready', body: 'Select to view.' }

test('native notifications are gated on actual window focus and validate their payload', () => {
  const { manager, notices, focus } = fixture()
  for (const patch of [{ userId: '' }, { conversationId: 'https://evil.test' }, { workspaceId: '../admin' }, { title: 'x'.repeat(121) }]) {
    assert.equal(manager.show({ ...payload, ...patch }), false)
  }
  assert.equal(manager.show(payload), true)
  assert.equal(manager.show(payload), false)
  assert.equal(notices.length, 1)
  focus()
  assert.equal(manager.show({ ...payload, messageId: 'reply-b' }), false)
})

test('clicking restores the window and passes an internal target back to the renderer', () => {
  const { manager, notices, messages } = fixture()
  manager.show(payload)
  notices[0].emit('click')
  assert.equal(notices[0].closed, true)
  assert.deepEqual(messages, [['desktop:reply-notification', { userId: 'user-a', conversationId: 'chat-a', workspaceId: null, privateChat: undefined }]])
  notices[0].emit('click')
  assert.equal(messages.length, 1)
})

test('focus, navigation, explicit cleanup and window close dismiss native notices and invalidate clicks', () => {
  for (const action of ['focus', 'navigation', 'clear', 'closed']) {
    const { manager, window, notices, messages } = fixture()
    manager.show(payload)
    if (action === 'navigation') window.webContents.emit('did-start-navigation')
    else if (action === 'clear') manager.clear()
    else window.emit(action)
    assert.equal(notices[0].closed, true)
    notices[0].emit('click')
    assert.equal(messages.length, 0)
  }
})

test('work notifications validate their payload and open the task on click', () => {
  const { manager, notices, messages, focus } = fixture()
  const work = { sessionId: '0d9c2a4e-1f6b-4c51-9a8e-3b7f2c1d5e60', kind: 'done', eventId: 'a1b2c3d4', title: 'Task finished', body: 'Select to view.' }
  for (const patch of [{ sessionId: '../x' }, { kind: 'chat' }, { eventId: 'a b' }, { title: '' }, { body: 'x'.repeat(301) }]) {
    assert.equal(manager.showWork({ ...work, ...patch }), false)
  }
  assert.equal(manager.showWork(work), true)
  assert.equal(manager.showWork(work), false, 'the same event shows once')
  assert.equal(manager.showWork({ ...work, kind: 'approval', eventId: 'request-1' }), true)
  notices[0].emit('click')
  assert.deepEqual(messages, [['desktop:work-notification', { sessionId: work.sessionId }]])
  assert.equal(notices[1].closed, true, 'restoring the window dismisses the other notices')
  focus()
  assert.equal(manager.showWork({ ...work, eventId: 'later' }), false)
})
