// Loaded as raw source inside the opaque content frame. Only pixels leave it.
addEventListener('load', async () => {
  try {
    await document.fonts.ready
    // Let the response's load handlers and first drawing frame finish.
    await new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(resolve))
      setTimeout(resolve, 150) // Background tabs may suspend animation frames.
    })
    const width = document.documentElement.clientWidth
    const height = Math.max(120, document.body.scrollHeight, document.documentElement.scrollHeight)
    const copy = document.documentElement.cloneNode(true)
    const canvases = document.querySelectorAll('canvas')
    copy.querySelectorAll('canvas').forEach((target, index) => {
      const original = canvases[index]
      const image = new Image()
      image.src = original.toDataURL()
      const style = getComputedStyle(original)
      for (const name of style) image.style.setProperty(name, style.getPropertyValue(name))
      target.replaceWith(image)
    })
    copy.querySelectorAll('meta,script,link,base,iframe,object,embed').forEach(node => node.remove())
    const freeze = document.createElement('style')
    freeze.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}'
    copy.querySelector('head').append(freeze)
    const markup = new XMLSerializer().serializeToString(copy)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    await image.decode()
    // Bound the snapshot buffer without cropping tall content.
    const scale = Math.min(2, maxWidth / width, maxHeight / height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(width * scale)
    canvas.height = Math.floor(height * scale)
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
    parent.postMessage({ channel, pixels }, '*', [pixels.data.buffer])
  } catch {
    parent.postMessage({ channel, error: true }, '*')
  }
}, { once: true })
