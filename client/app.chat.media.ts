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

  const dataUrl = canvas.toDataURL(PREVIEW_MIMETYPE, 0.8)
  return dataUrl.length <= PREVIEW_MAX_CHARS ? dataUrl : null
}

/** Same-origin URL that streams a file's full bytes from its Hypercore. */
function buildMediaUrl (coreKey: string, filename: string, mimeType: string) {
  const params = new URLSearchParams({ name: filename || 'file', mime: mimeType || 'application/octet-stream' })
  return `/media/${encodeURIComponent(coreKey)}?${params.toString()}`
}
