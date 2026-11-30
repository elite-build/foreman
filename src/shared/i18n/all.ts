// Every language at once, for a process that translates without waiting: main, the agent host and the tests. The
// renderer loads only the language it shows (loadLocale in ./index), so it never imports this.
import { de } from './de'
import { en } from './en'
import { es } from './es'
import { fr } from './fr'
import { registerCatalogue, type Catalogue, type Locale } from './index'
import { ja } from './ja'
import { ko } from './ko'
import { ptBR } from './pt-BR'
import { zhCN } from './zh-CN'

export const ALL_CATALOGUES: Record<Locale, Catalogue> = { en, 'zh-CN': zhCN, ja, ko, es, fr, de, 'pt-BR': ptBR }

for (const [locale, catalogue] of Object.entries(ALL_CATALOGUES) as [Locale, Catalogue][]) registerCatalogue(locale, catalogue)
