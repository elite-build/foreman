// Every Lucide icon by name, in a chunk of its own: loaded by lucideIcons.ts when a name outside its common icons is
// drawn, or the icon picker searches. Nothing else imports lucide-react's `icons`, so the startup bundle leaves them out.
import { icons, type LucideIcon } from 'lucide-react'

export const ICONS = icons as unknown as Readonly<Record<string, LucideIcon>>
