import type { BotProvider } from '../contract.ts'
import { meetDriver } from './meet/driver.ts'
import { teamsDriver } from './teams/driver.ts'
import type { ProviderDriver } from './types.ts'
import { zoomDriver } from './zoom/driver.ts'

export const DRIVERS: Record<BotProvider, ProviderDriver> = { meet: meetDriver, teams: teamsDriver, zoom: zoomDriver }
