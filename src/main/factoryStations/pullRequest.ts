// The Pull request station (docs/research/software-factory-impl-2.md §2.4). Until its slice lands it behaves as month 1's stub.
import { STUB_STATIONS, type StationRunner } from '../factory'
import type { StationKit } from './kit'

export const pullRequestStation = (_kit: StationKit): StationRunner => STUB_STATIONS.order['pull-request']
