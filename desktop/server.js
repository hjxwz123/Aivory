const form = document.getElementById('server-form')
const input = document.getElementById('server-url')
const button = document.getElementById('save')
const error = document.getElementById('server-error')
const localButton = document.getElementById('local-use')
let messages

window.desktopServer.info().then((state) => {
  messages = state.messages
  document.documentElement.lang = state.locale
  document.documentElement.dataset.accent = state.accent
  document.documentElement.dataset.theme = state.theme
  document.documentElement.classList.toggle('dark', state.theme === 'dark')
  document.getElementById('title').textContent = messages.serverTitle
  document.getElementById('server-label').textContent = messages.serverAddress
  document.getElementById('save-label').textContent = messages.connect
  document.getElementById('local-title').textContent = messages.localTitle
  document.getElementById('local-body').textContent = messages.localBody
  document.getElementById('local-label').textContent = state.local ? messages.localContinue : messages.localUse
  document.getElementById('local').hidden = false
  input.value = state.baseUrl || ''
  input.focus()
})
localButton.addEventListener('click', async () => {
  if (!messages || localButton.disabled) return
  localButton.disabled = true
  error.textContent = ''
  try {
    const result = await window.desktopServer.useLocal()
    if (result.error) error.textContent = messages[result.error]
  } catch { error.textContent = messages.serverSaveFailed }
  finally { localButton.disabled = false }
})
form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (!messages || button.disabled) return
  button.disabled = true
  error.textContent = ''
  input.removeAttribute('aria-invalid')
  try {
    const result = await window.desktopServer.save(input.value)
    if (result.error) {
      error.textContent = messages[result.error]
      input.setAttribute('aria-invalid', 'true')
      input.focus()
    }
  } catch { error.textContent = messages.serverSaveFailed }
  finally { button.disabled = false }
})
