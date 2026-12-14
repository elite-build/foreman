// The chat's model, effort and Fast, and Plan mode, above the message field: what the chat runs with. Only what the
// agent and model offer is shown (the computer's capability record and model list). A change applies from now on: a turn
// that is running takes it too, as the desktop's does, and the computer notes a model change in the chat.
import { useState } from 'react'
import { View } from 'react-native'
import { Cpu, Gauge, NotebookPen } from 'lucide-react-native'
import { capabilitiesFor, offers } from '@shared/agentCapabilities'
import type { EffortLevel, ModelInfo } from '@shared/agents'
import type { Session, SessionPatch } from '@shared/types'
import type { ComputerLink } from '../../api/connection'
import { agentName, errorText } from '../../store/format'
import { size, useTheme } from '../../theme'
import { Chip, Segmented, Sheet, SheetRow, SheetSwitch, StatusLine, Text } from '../../ui'

const EFFORT: Record<EffortLevel, string> = { none: 'Off', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' }
/** More than this many efforts don't fit side by side on a phone; they become rows. */
const SIDE_BY_SIDE = 4

function sameModel(info: ModelInfo, id: string): boolean {
  return info.id === id || (info.aliases ?? []).includes(id)
}

export interface ModelPicker {
  /** The chips above the field; null when the agent offers nothing to change here. */
  chips: React.ReactNode
  sheet: React.ReactNode
}

export function useModelPicker(link: ComputerLink, session: Session, enabled: boolean): ModelPicker {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const snapshot = link.snapshot
  const caps = snapshot?.agentCapabilities ? capabilitiesFor(snapshot.agentCapabilities, session.agent, session.instanceId) : undefined
  const catalog = snapshot?.catalog?.agents as Record<string, { models: ModelInfo[] } | undefined> | undefined
  const models = (catalog?.[session.agent]?.models ?? []).filter((m) => !m.hidden)
  const current = models.find((m) => sameModel(m, session.model))
  const canSwitch = caps ? offers(caps.sessions.modelSwitch) : false
  const canPlan = caps ? offers(caps.planning.planMode) : false
  const efforts = current?.efforts ?? []
  const effort = session.effort ?? current?.defaultEffort ?? null

  const patch = async (change: SessionPatch) => {
    setFailure(null)
    try {
      await link.call('updateSession', session.id, change)
    } catch (err) {
      setFailure(errorText(err))
    }
  }

  const showModel = enabled && ((canSwitch && models.length > 1) || efforts.length > 1 || Boolean(current?.supportsFast))
  const modelLabel = [current?.label ?? session.model, effort && efforts.length > 1 ? EFFORT[effort] : null, session.fastMode ? 'Fast' : null].filter(Boolean).join(' · ')
  const chips = enabled && (showModel || canPlan) ? (
    <View style={{ flexDirection: 'row', gap: size.gap, paddingBottom: 8, paddingHorizontal: 2 }}>
      {showModel ? <Chip label={modelLabel} menu leading={<Cpu size={15} color={theme.textSoft} strokeWidth={2} />} accessibilityLabel={`Model: ${modelLabel}. Change`} onPress={() => setOpen(true)} /> : null}
      {canPlan ? (
        <Chip
          label="Plan"
          selected={Boolean(session.planMode)}
          leading={<NotebookPen size={15} color={theme.textSoft} strokeWidth={2} />}
          accessibilityLabel={`Plan mode: ${agentName(session.agent)} plans first and changes nothing until you approve`}
          onPress={() => void patch({ planMode: !session.planMode })}
        />
      ) : null}
    </View>
  ) : null

  const sheet = (
    <Sheet visible={open} onClose={() => setOpen(false)} title="Model" kicker={`${agentName(session.agent)} · from now on`}>
      {failure ? <StatusLine tone="error" text={failure} /> : null}
      {canSwitch
        ? models.map((m) => (
            <SheetRow key={m.id} icon={Cpu} title={m.label} subtitle={m.description} selected={current ? m.id === current.id : sameModel(m, session.model)} onPress={() => void patch({ model: m.id })} />
          ))
        : current ? <SheetRow icon={Cpu} title={current.label} subtitle={`${agentName(session.agent)} keeps one model for a whole chat`} selected onPress={() => setOpen(false)} /> : null}
      {efforts.length > 1 ? (
        <View style={{ paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.line }}>
          <Text variant="label" style={{ paddingHorizontal: 24, paddingBottom: 6 }}>EFFORT</Text>
          {efforts.length <= SIDE_BY_SIDE ? (
            <View style={{ paddingHorizontal: 24, paddingBottom: 12 }}>
              <Segmented label="Effort" options={efforts.map((e) => ({ value: e, label: EFFORT[e] }))} value={effort} onChange={(value) => void patch({ effort: value })} />
            </View>
          ) : (
            efforts.map((e) => <SheetRow key={e} title={EFFORT[e]} selected={e === effort} onPress={() => void patch({ effort: e })} />)
          )}
        </View>
      ) : null}
      {current?.supportsFast ? <SheetSwitch icon={Gauge} title="Fast mode" subtitle="Quicker replies; uses more of your plan" value={Boolean(session.fastMode)} onChange={(fastMode) => void patch({ fastMode })} /> : null}
    </Sheet>
  )

  return { chips, sheet }
}
