/**
 * Inline media previews for file uploads.
 */

const PREVIEWABLE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const PREVIEW_MIMETYPE = 'image/webp'
const PREVIEW_MAX_EDGE = 256
const PREVIEW_MAX_CHARS = 96 * 1024
const PREVIEW_DATA_URL_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/

/** True when a message's preview field is a well-formed base64 image data URL. */
function isPreviewDataUrl (preview: unknown): preview is string {
  return typeof preview === 'string' && PREVIEW_DATA_URL_RE.test(preview)
}

async function makeImagePreview (file: File): Promise<string | null> {
  if (!PREVIEWABLE_IMAGE_MIMES.has(file.type)) return null
  if (file.type === 'image/gif' && file.size * 1.4 <= PREVIEW_MAX_CHARS) {
    const dataUrl = await fileToDataURL(file)
    return isPreviewDataUrl(dataUrl) && dataUrl.length <= PREVIEW_MAX_CHARS ? dataUrl : null
  }

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return null
  }

  const scale = Math.min(1, PREVIEW_MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    bitmap.close()
    return null
  }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()

  let dataUrl = canvas.toDataURL(PREVIEW_MIMETYPE, 0.8)
  if (!dataUrl.startsWith(`data:${PREVIEW_MIMETYPE}`)) {
    // Engines without a webp encoder (WebKit/Safari, Tauri's WKWebView) fall
    // back to PNG, which often exceeds PREVIEW_MAX_CHARS; re-encode as JPEG
    // over a white backdrop since JPEG has no alpha channel.
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    dataUrl = canvas.toDataURL('image/jpeg', 0.8)
  }
  return dataUrl.length <= PREVIEW_MAX_CHARS ? dataUrl : null
}

/** Same-origin URL that streams a file's full bytes from its Hypercore. */
function buildMediaUrl (coreKey: string, filename: string, mimeType: string) {
  const params = new URLSearchParams({ name: filename || 'file', mime: mimeType || 'application/octet-stream' })
  return `/media/${encodeURIComponent(coreKey)}?${params.toString()}`
}

let activeImageLightbox: HTMLDivElement | null = null

/** Remove the fullscreen image lightbox and detach its Escape-key listener. */
function closeImageLightbox () {
  if (!activeImageLightbox) return
  activeImageLightbox.remove()
  activeImageLightbox = null
  document.removeEventListener('keydown', handleImageLightboxKeydown, true)
}

/** Close the lightbox on Escape. */
function handleImageLightboxKeydown (event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  event.preventDefault()
  closeImageLightbox()
}

/**
 * Copy the full image to the clipboard.
 * The async Clipboard API only accepts PNG, so non-PNG sources are re-encoded
 * through a canvas first. Returns false on any failure (fetch, decode, permission).
 */
async function copyImageToClipboard (url: string): Promise<boolean> {
  try {
    const res = await fetch(url)
    if (!res.ok) return false
    let blob = await res.blob()

    if (blob.type !== 'image/png') {
      const bitmap = await createImageBitmap(blob)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        bitmap.close()
        return false
      }
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!png) return false
      blob = png
    }

    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return true
  } catch {
    return false
  }
}

/**
 * Open a Discord-style fullscreen lightbox for an image message.
 * Shows the embedded thumbnail immediately, swaps in the full-resolution image
 * once streamed, and offers Download / Copy / Details actions. Click the image
 * to toggle 1:1 zoom; click the backdrop, ✕, or press Escape to close.
 */
function openImageLightbox (msg: ClientMessage) {
  if (!msg?.coreKey || !isPreviewDataUrl(msg.preview)) return
  closeImageLightbox()

  const filename = msg.filename || 'image'
  const mimeType = msg.mimeType || 'application/octet-stream'
  const fullUrl = buildMediaUrl(msg.coreKey, filename, mimeType)

  const overlay = document.createElement('div')
  overlay.className = 'fixed inset-0 z-50 bg-black/80 flex flex-col items-center justify-center gap-2 fade-in overflow-auto'
  overlay.innerHTML = `
    <button type="button" class="lightbox-close fixed top-4 right-4 w-9 h-9 rounded-full bg-quibble-serverbar text-quibble-text text-lg leading-none hover:bg-quibble-hover z-10" title="Close" aria-label="Close">✕</button>
    <img src="${msg.preview}" alt="${esc(filename)}" class="lightbox-image rounded-md object-contain max-w-[90vw] max-h-[80vh] cursor-zoom-in">
    <div class="flex items-center gap-4 text-sm text-quibble-text-m">
      <button type="button" class="lightbox-download hover:text-quibble-text hover:underline">Download</button>
      <button type="button" class="lightbox-copy hover:text-quibble-text hover:underline">Copy</button>
      <button type="button" class="lightbox-details-toggle hover:text-quibble-text hover:underline">Details</button>
    </div>
    <div class="lightbox-details hidden bg-quibble-serverbar border border-quibble-divider rounded-lg px-4 py-2 text-xs text-quibble-text-s max-w-[90vw]"></div>
  `

  const image = overlay.querySelector('.lightbox-image') as HTMLImageElement
  const details = overlay.querySelector('.lightbox-details') as HTMLDivElement

  // Swap the thumbnail for the full-resolution image once it has streamed in.
  const full = new Image()
  full.onload = () => {
    if (activeImageLightbox === overlay) image.src = fullUrl
  }
  full.src = fullUrl

  const renderDetails = () => {
    const rows: Array<[string, string]> = [
      ['Name', filename],
      ['Type', mimeType],
      ['Size', formatBytes(msg.size || 0)],
      ['Dimensions', full.naturalWidth ? `${full.naturalWidth} × ${full.naturalHeight}` : 'Loading…'],
      ['Sent by', msg.senderName || 'Unknown'],
      ['Sent', formatDate(msg.timestamp)]
    ]
    details.innerHTML = rows
      .map(([label, value]) => `<div class="flex gap-2"><span class="w-24 text-quibble-text-m">${esc(label)}</span><span class="min-w-0 break-all">${esc(value)}</span></div>`)
      .join('')
  }

  image.addEventListener('click', () => {
    const zoomed = image.classList.toggle('cursor-zoom-out')
    image.classList.toggle('cursor-zoom-in', !zoomed)
    image.classList.toggle('max-w-[90vw]', !zoomed)
    image.classList.toggle('max-h-[80vh]', !zoomed)
    image.classList.toggle('max-w-none', zoomed)
    image.classList.toggle('max-h-none', zoomed)
  })

  overlay.querySelector('.lightbox-close')?.addEventListener('click', closeImageLightbox)
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closeImageLightbox()
  })

  overlay.querySelector('.lightbox-download')?.addEventListener('click', () => {
    send({
      type: 'download-file',
      roomKey: state.activeRoom,
      coreKey: msg.coreKey,
      fileName: filename,
      mimeType
    })
  })

  const copyButton = overlay.querySelector('.lightbox-copy') as HTMLButtonElement | null
  copyButton?.addEventListener('click', async () => {
    copyButton.textContent = 'Copying…'
    const ok = await copyImageToClipboard(fullUrl)
    copyButton.textContent = ok ? 'Copied!' : 'Copy failed'
    setTimeout(() => { copyButton.textContent = 'Copy' }, 1500)
  })

  overlay.querySelector('.lightbox-details-toggle')?.addEventListener('click', () => {
    renderDetails()
    details.classList.toggle('hidden')
  })

  document.body.appendChild(overlay)
  activeImageLightbox = overlay
  document.addEventListener('keydown', handleImageLightboxKeydown, true)
}
