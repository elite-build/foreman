import type { SVGProps } from 'react'

// The hat colours, in the order a picker offers them. Each is a hat and brim pair of tokens (--hat-<colour>,
// --hat-<colour>-shade in tokens.css). They mark who someone is, never a state.
export const hardHatColours = ['orange', 'pink', 'teal', 'blue', 'green', 'purple', 'yellow', 'red', 'cyan', 'lime', 'brown'] as const
// Slate isn't offered: it is the quietest hat, drawn for a colour this build doesn't know. An employee stored with it
// (before it left the picker) still wears it.
export type HardHatColour = (typeof hardHatColours)[number] | 'slate'

// A colour read back from storage may be one this build doesn't know (a newer version wrote it).
export function isHardHatColour(value: unknown): value is HardHatColour {
  return typeof value === 'string' && (value === FALLBACK || (hardHatColours as readonly string[]).includes(value))
}

// Drawn when the colour isn't one of hardHatColours: the quietest hat.
const FALLBACK = 'slate'

// The figure on a 64×64 grid: an outline round the whole figure (drawn first, wider, under everything), the face, its
// eyes and smile, the hat's dome and brim, and the logo's >_ on the dome.
const DOME = 'M11 35 C11 18 20 7 32 7 C44 7 53 18 53 35 Z'

type HardHatCommon = Omit<SVGProps<SVGSVGElement>, 'children' | 'role' | 'aria-hidden' | 'aria-label' | 'focusable' | 'width' | 'height' | 'viewBox'> & {
  // Width and height in px (16, 20, 24, 32, 40, 48 or 64 suit the grid). Default 24.
  size?: number
  // The employee's (or the person's) name, when the avatar stands alone: it becomes role="img" with this name. Omit it
  // when the name is shown beside the avatar, which then is hidden from assistive tech.
  label?: string
  // Hidden from assistive tech even with a label.
  decorative?: boolean
}

export type HardHatProps = HardHatCommon &
  (
    | {
        // The hat's colour. An unknown value draws the slate hat.
        colour: HardHatColour
        person?: undefined
      }
    | {
        // The person, not an AI employee: their name (or the word for them), whose first letter is drawn on a neutral
        // disc. Never a hat, so a person and an employee are told apart by shape, not by colour or a word alone.
        person: string
        colour?: undefined
      }
  )

// An AI employee's avatar: a little person in Foreman's hard hat, the hat in the employee's colour. With `person`, the
// person's: their initial in a neutral circle. Not interactive.
export function HardHat({ colour, person, size = 24, label, decorative, className, ...rest }: HardHatProps) {
  const named = Boolean(label) && !decorative
  const common = {
    viewBox: '0 0 64 64',
    width: size,
    height: size,
    focusable: 'false' as const,
    ...(named ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true as const })
  }
  if (person !== undefined) {
    const initial = Array.from(person.trim())[0]?.toLocaleUpperCase() ?? ''
    return (
      <svg {...rest} className={className ? `ui-hard-hat ui-hard-hat--person ${className}` : 'ui-hard-hat ui-hard-hat--person'} {...common}>
        <circle className="ui-hard-hat__disc" cx="32" cy="32" r="31" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        <text className="ui-hard-hat__initial" x="32" y="33" textAnchor="middle" dominantBaseline="central" fontSize="32">
          {initial}
        </text>
      </svg>
    )
  }
  const hat = isHardHatColour(colour) ? colour : FALLBACK
  return (
    <svg {...rest} className={className ? `ui-hard-hat ${className}` : 'ui-hard-hat'} data-colour={hat} {...common}>
      <g className="ui-hard-hat__outline" strokeWidth="5" strokeLinejoin="round">
        <ellipse cx="32" cy="44" rx="16" ry="14" />
        <path d={DOME} />
        <rect x="5" y="31" width="54" height="8" rx="4" />
      </g>
      <ellipse className="ui-hard-hat__face" cx="32" cy="44" rx="16" ry="14" />
      <circle className="ui-hard-hat__ink" cx="25.5" cy="45" r="3" />
      <circle className="ui-hard-hat__ink" cx="38.5" cy="45" r="3" />
      <path className="ui-hard-hat__line" d="M27.5 51 Q32 55 36.5 51" fill="none" strokeWidth="3" strokeLinecap="round" />
      <path className="ui-hard-hat__hat" d={DOME} />
      <rect className="ui-hard-hat__brim" x="5" y="31" width="54" height="8" rx="4" />
      <path className="ui-hard-hat__line" d="M21.5 15.5 L28 21 L21.5 26.5" fill="none" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <rect className="ui-hard-hat__ink" x="30.5" y="23.5" width="11" height="4.5" rx="2.25" />
    </svg>
  )
}
