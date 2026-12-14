// What a message being written carries, above its field: an image as a thumbnail, a file as its name. Tapping one takes
// it off. Also the sheet that adds them: Photos, Camera, Files, and Paste when an image is on the clipboard.
import { useEffect, useState } from 'react'
import { Image, Pressable, ScrollView, View } from 'react-native'
import { Camera, ClipboardPaste, FileText, FolderOpen, Images, X } from 'lucide-react-native'
import { size, useTheme } from '../../theme'
import { Sheet, SheetRow, Text } from '../../ui'
import { clipboardHasImage, MAX_IMAGES, type PickedImage, type Source } from './pickImages'

export interface AttachedImagesProps {
  images: PickedImage[]
  onRemove(uri: string): void
  /** While the message is going: they can't be taken off then. */
  disabled?: boolean
}

const THUMB = 64

export function AttachedImages({ images, onRemove, disabled = false }: AttachedImagesProps) {
  const theme = useTheme()
  if (images.length === 0) return null
  return (
    <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: size.gap, paddingBottom: 10 }}>
      {images.map((image, index) => (
        <Pressable
          key={image.uri}
          accessibilityRole="button"
          accessibilityLabel={image.kind === 'file' ? `Remove ${image.name}` : `Remove image ${index + 1}`}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => onRemove(image.uri)}
          style={({ pressed }) => [{ width: image.kind === 'file' ? 104 : THUMB, height: THUMB }, pressed && { opacity: 0.7 }]}
        >
          {image.kind === 'file' ? (
            <View style={{ width: 104, height: THUMB, borderRadius: size.radius, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.raised, alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 6 }}>
              <FileText size={18} color={theme.textSoft} strokeWidth={2} />
              <Text variant="small" numberOfLines={1} style={{ maxWidth: 92 }}>{image.name}</Text>
            </View>
          ) : (
            <Image source={{ uri: image.uri }} style={{ width: THUMB, height: THUMB, borderRadius: size.radius, borderWidth: 1, borderColor: theme.line }} />
          )}
          <View style={{ position: 'absolute', top: 4, right: 4, width: 22, height: 22, borderRadius: size.radiusFull, backgroundColor: theme.sheet, borderWidth: 1, borderColor: theme.control, alignItems: 'center', justifyContent: 'center' }}>
            <X size={14} color={theme.text} strokeWidth={2.4} />
          </View>
        </Pressable>
      ))}
    </ScrollView>
  )
}

export interface AttachSheetProps {
  visible: boolean
  onClose(): void
  /** How many more this message can take. */
  room: number
  onPick(source: Source): void
}

// Where an attachment comes from. Each opens the phone's own picker or camera; nothing is sent until Send.
export function AttachSheet({ visible, onClose, room, onPick }: AttachSheetProps) {
  const [pasteable, setPasteable] = useState(false)
  useEffect(() => {
    if (!visible) return
    let current = true
    void clipboardHasImage().then((has) => { if (current) setPasteable(has) })
    return () => { current = false }
  }, [visible])
  const pick = (source: Source) => { onClose(); onPick(source) }
  return (
    <Sheet visible={visible} onClose={onClose} title="Attach" kicker={room < MAX_IMAGES ? `${room} more ${room === 1 ? 'fits' : 'fit'} in this message` : `Up to ${MAX_IMAGES} in a message`}>
      <SheetRow icon={Images} title="Photos" subtitle="Screenshots and photos from this phone" onPress={() => pick('photos')} />
      <SheetRow icon={Camera} title="Camera" subtitle="A whiteboard, a screen, a sketch" onPress={() => pick('camera')} />
      <SheetRow icon={FolderOpen} title="Files" subtitle="A log or a document, up to about 650 KB" onPress={() => pick('files')} />
      <SheetRow icon={ClipboardPaste} title="Paste" subtitle={pasteable ? 'The image you copied' : 'Copy an image first'} disabled={!pasteable} onPress={() => pick('paste')} />
    </Sheet>
  )
}
