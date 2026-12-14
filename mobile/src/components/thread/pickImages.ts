// What a message carries from the phone: screenshots and photos (the library or the camera), files (a log someone sent
// you), and an image on the clipboard. Each one goes to the computer in a single socket frame (MAX_CLIENT_FRAME_BYTES,
// 1 MB, in src/shared/api.ts): an image is re-encoded as JPEG and, when still too big, scaled down further until its
// Base64 fits with room for the call around it; a file that doesn't fit is refused with its size.
import { useState } from 'react'
import * as Clipboard from 'expo-clipboard'
import * as DocumentPicker from 'expo-document-picker'
import * as ImagePicker from 'expo-image-picker'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'

export interface PickedImage {
  /** A local file, for the thumbnail. */
  uri: string
  name: string
  base64: string
  /** An image shows as a thumbnail; a file as its name. */
  kind: 'image' | 'file'
}

/** How many attachments one message takes. */
export const MAX_IMAGES = 4

// Under the 1 MB frame, leaving room for the method, ids and JSON around the data.
const MAX_BASE64 = 900 * 1024
// Longest side and JPEG quality, tried in turn. A phone screenshot's text stays readable at the first.
const STEPS: Array<[number, number]> = [[1600, 0.75], [1280, 0.6], [960, 0.5]]

function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
}

/** Opens the system photo picker. Resolves to nothing when the person backs out. */
export async function pickImages(limit: number): Promise<PickedImage[]> {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: limit > 1, selectionLimit: limit, quality: 1 })
  if (result.canceled) return []
  const at = stamp()
  const picked: PickedImage[] = []
  for (const [index, asset] of result.assets.slice(0, limit).entries()) picked.push(await shrink(asset.uri, `screenshot-${at}-${index + 1}.jpg`, asset.width, asset.height))
  return picked
}

/** Takes a photo with the camera (asking for it the first time). Nothing when the person backs out or says no. */
export async function takePhoto(): Promise<PickedImage[]> {
  const permission = await ImagePicker.requestCameraPermissionsAsync()
  if (!permission.granted) throw new Error('Foreman can’t use the camera. Allow it in the phone’s settings to take a photo here.')
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 })
  if (result.canceled) return []
  const asset = result.assets[0]
  return asset ? [await shrink(asset.uri, `photo-${stamp()}.jpg`, asset.width, asset.height)] : []
}

/** Opens the system file picker. An image is made small enough like a screenshot; any other file is sent as it is. */
export async function pickFiles(limit: number): Promise<PickedImage[]> {
  const result = await DocumentPicker.getDocumentAsync({ multiple: limit > 1, copyToCacheDirectory: true })
  if (result.canceled) return []
  const picked: PickedImage[] = []
  for (const asset of result.assets.slice(0, limit)) {
    if (asset.mimeType?.startsWith('image/') && !asset.mimeType.includes('svg')) {
      picked.push(await shrink(asset.uri, asset.name.replace(/\.[^.]+$/, '') + '.jpg'))
      continue
    }
    // Refused by its size first, so a large file is never read into memory; then by what it came to, for one without a size.
    const tooBig = (bytes: number) => new Error(`${asset.name} is ${sizeWords(bytes)}. From the phone a file can be up to about 650 KB.`)
    if (asset.size !== undefined && asset.size > MAX_BASE64 * 0.75) throw tooBig(asset.size)
    const base64 = await readBase64(asset.uri)
    if (base64.length > MAX_BASE64) throw tooBig(asset.size ?? base64.length * 0.75)
    picked.push({ uri: asset.uri, name: asset.name, base64, kind: 'file' })
  }
  return picked
}

/** Whether the clipboard holds an image now (a screenshot copied in another app). */
export async function clipboardHasImage(): Promise<boolean> {
  try { return await Clipboard.hasImageAsync() } catch { return false }
}

/** The image on the clipboard, made small enough to send. */
export async function pasteImage(): Promise<PickedImage[]> {
  const image = await Clipboard.getImageAsync({ format: 'png' })
  if (!image) throw new Error('There is no image on the clipboard. Copy a screenshot first.')
  return [await shrink(image.data, `pasted-${stamp()}.jpg`, image.size.width, image.size.height)]
}

function sizeWords(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
}

/** A local file's contents as Base64, read the way React Native reads any URI. */
async function readBase64(uri: string): Promise<string> {
  const blob = await (await fetch(uri)).blob()
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not read that file.'))
    reader.readAsDataURL(blob)
  })
  return url.slice(url.indexOf(',') + 1)
}

async function shrink(uri: string, name: string, width?: number, height?: number): Promise<PickedImage> {
  let w = width ?? 0
  let h = height ?? 0
  if (!w || !h) {
    const probe = await ImageManipulator.manipulate(uri).renderAsync()
    w = probe.width
    h = probe.height
  }
  const long = Math.max(w, h)
  for (const [side, compress] of STEPS) {
    const context = ImageManipulator.manipulate(uri)
    if (long > side) context.resize(w >= h ? { width: side } : { height: side })
    const image = await context.renderAsync()
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress, base64: true })
    if (saved.base64 && saved.base64.length <= MAX_BASE64) return { uri: saved.uri, name, base64: saved.base64, kind: 'image' }
  }
  throw new Error('That image is too large to send from the phone.')
}

export type Source = 'photos' | 'camera' | 'files' | 'paste'

/** What a message being written carries: adding from a source (up to MAX_IMAGES), removing one, clearing. */
export function usePickedImages(onError: (message: string | null) => void) {
  const [images, setImages] = useState<PickedImage[]>([])
  const [picking, setPicking] = useState(false)
  const full = images.length >= MAX_IMAGES
  const add = async (source: Source = 'photos') => {
    if (picking || full) return
    setPicking(true)
    onError(null)
    try {
      const room = MAX_IMAGES - images.length
      const picked = source === 'camera' ? await takePhoto() : source === 'files' ? await pickFiles(room) : source === 'paste' ? await pasteImage() : await pickImages(room)
      setImages((current) => [...current, ...picked].slice(0, MAX_IMAGES))
    } catch (err) {
      onError(err instanceof Error && err.message !== '' ? err.message : 'Could not add that.')
    } finally {
      setPicking(false)
    }
  }
  const remove = (uri: string) => setImages((current) => current.filter((i) => i.uri !== uri))
  const clear = () => setImages([])
  return { images, picking, full, add, remove, clear }
}
