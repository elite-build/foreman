// The screenshots a message being written carries, as thumbnails above its field. Tapping one takes it off.
import { Image, Pressable, ScrollView, View } from 'react-native'
import { X } from 'lucide-react-native'
import { size, useTheme } from '../../theme'
import type { PickedImage } from './pickImages'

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
          accessibilityLabel={`Remove screenshot ${index + 1}`}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => onRemove(image.uri)}
          style={({ pressed }) => [{ width: THUMB, height: THUMB }, pressed && { opacity: 0.7 }]}
        >
          <Image source={{ uri: image.uri }} style={{ width: THUMB, height: THUMB, borderRadius: size.radius, borderWidth: 1, borderColor: theme.line }} />
          <View style={{ position: 'absolute', top: 4, right: 4, width: 22, height: 22, borderRadius: size.radiusFull, backgroundColor: theme.sheet, borderWidth: 1, borderColor: theme.control, alignItems: 'center', justifyContent: 'center' }}>
            <X size={14} color={theme.text} strokeWidth={2.4} />
          </View>
        </Pressable>
      ))}
    </ScrollView>
  )
}
