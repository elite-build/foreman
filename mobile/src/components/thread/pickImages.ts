// Screenshots and photos from the phone's library, made small enough to send. Each one goes to the computer in a single
// socket frame (MAX_CLIENT_FRAME_BYTES, 1 MB, in src/shared/api.ts), so it is re-encoded as JPEG and, when still too big,
// scaled down further until its Base64 fits with room for the call around it.
import { useState } from 'react'
import * as ImagePicker from 'expo-image-picker'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'

export interface PickedImage {
  /** A local file, for the thumbnail. */
  uri: string
  name: string
  base64: string
}

/** How many images one message takes. */
export const MAX_IMAGES = 4

// Under the 1 MB frame, leaving room for the method, ids and JSON around the data.
const MAX_BASE64 = 900 * 1024
// Longest side and JPEG quality, tried in turn. A phone screenshot's text stays readable at the first.
const STEPS: Array<[number, number]> = [[1600, 0.75], [1280, 0.6], [960, 0.5]]

/** Opens the system photo picker. Resolves to nothing when the person backs out. */
export async function pickImages(limit: number): Promise<PickedImage[]> {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: limit > 1, selectionLimit: limit, quality: 1 })
  if (result.canceled) return []
  const stamp = Date.now()
  const picked: PickedImage[] = []
  for (const [index, asset] of result.assets.slice(0, limit).entries()) picked.push(await shrink(asset, `screenshot-${stamp}-${index + 1}.jpg`))
  return picked
}

async function shrink(asset: ImagePicker.ImagePickerAsset, name: string): Promise<PickedImage> {
  const long = Math.max(asset.width, asset.height)
  for (const [side, compress] of STEPS) {
    const context = ImageManipulator.manipulate(asset.uri)
    if (long > side) context.resize(asset.width >= asset.height ? { width: side } : { height: side })
    const image = await context.renderAsync()
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress, base64: true })
    if (saved.base64 && saved.base64.length <= MAX_BASE64) return { uri: saved.uri, name, base64: saved.base64 }
  }
  throw new Error('That image is too large to send from the phone.')
}

/** The images a message being written carries: adding from the picker (up to MAX_IMAGES), removing one, clearing. */
export function usePickedImages(onError: (message: string | null) => void) {
  const [images, setImages] = useState<PickedImage[]>([])
  const [picking, setPicking] = useState(false)
  const full = images.length >= MAX_IMAGES
  const add = async () => {
    if (picking || full) return
    setPicking(true)
    onError(null)
    try {
      const picked = await pickImages(MAX_IMAGES - images.length)
      setImages((current) => [...current, ...picked].slice(0, MAX_IMAGES))
    } catch (err) {
      onError(err instanceof Error && err.message !== '' ? err.message : 'Could not add that image.')
    } finally {
      setPicking(false)
    }
  }
  const remove = (uri: string) => setImages((current) => current.filter((i) => i.uri !== uri))
  const clear = () => setImages([])
  return { images, picking, full, add, remove, clear }
}
