// Keep board markings and solder-joint details readable while limiting the
// amount of Supabase Storage consumed by routine repair evidence.
export const REPAIR_PHOTO_MAX_EDGE = 2560
export const REPAIR_PHOTO_TARGET_BYTES = 850 * 1024
export const REPAIR_PHOTO_DETAIL_BYTES = 1536 * 1024
export const REPAIR_PHOTO_UPLOAD_LIMIT = 3 * 1024 * 1024
const QUALITIES = [0.9, 0.86, 0.82] as const

function canvasBlob(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob || blob.size === 0) reject(new Error('Photo could not be compressed. Please choose another photo.'))
      else resolve(blob)
    }, 'image/jpeg', quality)
  })
}

export async function prepareRepairPhoto(file: File): Promise<File> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
      file.size === 0 || file.size > 25_000_000) {
    throw new Error('Please choose a JPEG, PNG or WebP photo smaller than 25 MB.')
  }
  const image = await createImageBitmap(file)
  try {
    if (!image.width || !image.height) throw new Error('The photo could not be decoded.')
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Photo could not be prepared. Please try another image.')

    const longEdge = Math.max(image.width, image.height)
    // Try full detail first, then only reduce dimensions for unusually large,
    // high-entropy images. Never upscale a small photograph.
    for (const maxEdge of [REPAIR_PHOTO_MAX_EDGE, 2240, 1920, 1600]) {
      const scale = Math.min(1, maxEdge / longEdge)
      const width = Math.max(1, Math.round(image.width * scale))
      const height = Math.max(1, Math.round(image.height * scale))
      if (canvas.width === width && canvas.height === height && maxEdge !== REPAIR_PHOTO_MAX_EDGE) continue
      canvas.width = width
      canvas.height = height
      // White background for transparent PNGs and high-quality resampling.
      context.fillStyle = '#fff'
      context.fillRect(0, 0, width, height)
      context.imageSmoothingEnabled = true
      context.imageSmoothingQuality = 'high'
      context.drawImage(image, 0, 0, width, height)
      let bestDetail: Blob | undefined
      let last: Blob | undefined
      for (const quality of QUALITIES) {
        const blob = await canvasBlob(canvas, quality)
        last = blob
        if (blob.size <= REPAIR_PHOTO_TARGET_BYTES) {
          // Re-encoding via canvas also strips source EXIF/GPS metadata.
          return new File([blob], 'repair-photo.jpg', { type: 'image/jpeg' })
        }
        if (blob.size <= REPAIR_PHOTO_DETAIL_BYTES && !bestDetail) bestDetail = blob
      }
      // Preserve resolution and quality instead of aggressively shrinking a
      // close-up purely to hit the preferred size.
      if (bestDetail) return new File([bestDetail], 'repair-photo.jpg', { type: 'image/jpeg' })
      if (maxEdge === 1600 || longEdge <= maxEdge && longEdge <= 1600) {
        if (last && last.size <= REPAIR_PHOTO_UPLOAD_LIMIT)
          return new File([last], 'repair-photo.jpg', { type: 'image/jpeg' })
      }
    }
    throw new Error('Photo is still too large. Take a closer shot of the relevant area and try again.')
  } finally {
    image.close()
  }
}
