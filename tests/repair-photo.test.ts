import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareRepairPhoto, REPAIR_PHOTO_TARGET_BYTES } from '@/lib/repair-photo'

describe('repair evidence photo compression', () => {
  let image: { width: number; height: number; close: ReturnType<typeof vi.fn> }
  let canvas: any
  let sizes: number[]
  let encodes: { quality: number; width: number; height: number }[]
  beforeEach(() => {
    image = { width: 4032, height: 3024, close: vi.fn() }
    sizes = []
    encodes = []
    canvas = {
      width: 300, height: 150,
      getContext: () => ({ drawImage: vi.fn(), fillRect: vi.fn() }),
      toBlob: (callback: (b: Blob) => void, type: string, quality: number) => {
        encodes.push({ quality, width: canvas.width, height: canvas.height })
        callback(new Blob([new Uint8Array(sizes.shift() ?? 300_000)], { type }))
      },
    }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => image))
    vi.stubGlobal('document', { createElement: () => canvas })
  })
  afterEach(() => vi.unstubAllGlobals())
  const file = () => new File([new Uint8Array(1_000_000)], 'test.jpg', {type:'image/jpeg'})

  it('retains a 2560px long edge with good JPEG quality and targets under 850 KiB', async () => {
    sizes.push(1_100_000, 790_000)
    const photo = await prepareRepairPhoto(file())
    expect(encodes).toEqual([
      { quality: 0.9, width: 2560, height: 1920 },
      { quality: 0.86, width: 2560, height: 1920 }
    ])
    expect(photo.size).toBeLessThanOrEqual(REPAIR_PHOTO_TARGET_BYTES)
    expect(photo.type).toBe('image/jpeg')
    expect(image.close).toHaveBeenCalledOnce()
  })
  it('retains higher quality for detailed board images if the preferred target cannot be reached', async () => {
    sizes.push(1_400_000, 1_100_000, 950_000)
    const photo = await prepareRepairPhoto(file())
    expect(photo.size).toBe(1_400_000)
    expect(encodes.every(e => e.width === 2560)).toBe(true)
  })
  it('does not upscale small close-ups', async () => {
    image.width = 1200; image.height = 900
    sizes.push(200_000)
    await prepareRepairPhoto(file())
    expect(encodes[0]).toEqual({quality:0.9,width:1200,height:900})
  })
  it('reduces the dimensions only for unusually large images', async () => {
    sizes.push(2_500_000,2_000_000,1_700_000,780_000)
    const photo = await prepareRepairPhoto(file())
    expect(encodes[3]).toEqual({quality:0.9,width:2240,height:1680})
    expect(photo.size).toBe(780_000)
  })
  it('rejects unsupported images', async () => {
    await expect(prepareRepairPhoto(new File(['image'],'test.svg',{type:'image/svg+xml'}))).rejects.toThrow('JPEG')
    expect(encodes).toHaveLength(0)
  })
})
