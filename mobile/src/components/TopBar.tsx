// The bar both tabs share: the Foreman mark (opens computers and settings), the "show work from" chip, and New workspace.
import { useState } from 'react'
import { View } from 'react-native'
import { useRouter } from 'expo-router'
import { Check, Monitor, Plus, Zap } from 'lucide-react-native'
import { useApp } from '../store/AppProvider'
import { useComputerFilter } from '../store/filter'
import { canOperate, linkState } from '../store/format'
import { AppBar, Button, Chip, IconButton, Row, Sheet, StatusMark } from '../ui'
import { size, useTheme } from '../theme'

export interface TopBarProps {
  title: string
}

export function TopBar({ title }: TopBarProps) {
  const theme = useTheme()
  const router = useRouter()
  const { links } = useApp()
  const { computerId, setComputerId } = useComputerFilter()
  const [open, setOpen] = useState(false)
  // The same fallback as useFilteredLinks: a chosen computer that is no longer paired reads as all computers.
  const chosen = computerId === null ? null : links.find((link) => link.computer.id === computerId) ?? null
  const chipLabel = chosen ? chosen.serverName : `All computers · ${links.length}`

  const choose = (id: string | null) => {
    setComputerId(id)
    setOpen(false)
  }

  return (
    <>
      <AppBar
        title={title}
        large
        left={<IconButton icon={Zap} color={theme.accent} label="Computers and settings" onPress={() => router.push('/computers')} />}
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
            <Chip label={chipLabel} icon={Monitor} accessibilityLabel={`Show work from: ${chipLabel}`} onPress={() => setOpen(true)} />
            {links.some(canOperate) ? (
              <IconButton icon={Plus} label="New workspace" onPress={() => router.push('/new')} />
            ) : null}
          </View>
        }
      />
      <Sheet visible={open} onClose={() => setOpen(false)} title="Show work from">
        <View style={{ marginHorizontal: -size.pad }}>
          <Row
            first
            title="All computers"
            accessibilityLabel={computerId === null ? 'All computers, selected' : 'All computers'}
            trailing={computerId === null ? <Check size={18} color={theme.text} strokeWidth={2} /> : null}
            onPress={() => choose(null)}
          />
          {links.map((link) => {
            const state = linkState(link)
            const selected = computerId === link.computer.id
            return (
              <Row
                key={link.computer.id}
                title={link.serverName}
                accessibilityLabel={`${link.serverName}, ${state.word}${selected ? ', selected' : ''}`}
                leading={<StatusMark state={state.mark} label={state.word} />}
                trailing={selected ? <Check size={18} color={theme.text} strokeWidth={2} /> : null}
                onPress={() => choose(link.computer.id)}
              />
            )
          })}
        </View>
        <Button
          label="Computers and pairing"
          variant="secondary"
          full
          onPress={() => {
            setOpen(false)
            router.push('/computers')
          }}
        />
      </Sheet>
    </>
  )
}
