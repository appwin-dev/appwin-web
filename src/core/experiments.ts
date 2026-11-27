import type { AnalyticsProps, AnalyticsValue } from '../analytics/types.ts'
import type { AppwinStorage } from './storage.ts'

/** A flag's value for this visitor: `false` (not in it), `true` (a boolean flag on) or the variant key. */
type FlagValue = boolean | string

/** The flags of one page load: what the site reads until the next load. */
interface Snapshot {
  flags: Record<string, FlagValue>
  payloads: Record<string, unknown>
}

const EMPTY: Snapshot = { flags: {}, payloads: {} }
const CACHE_KEY = 'experiments'

/** The frozen name of the exposure event (AB-2). */
export const EXPOSURE_EVENT = 'experiment_exposure'

/**
 * Parses a `/api/sdk/v1/flags` body. `null` without a `flags` object: such a body is never
 * cached. `payloads` is optional (servers older than the A/B tests do not send it).
 */
export function parseFlags(body: unknown): Snapshot | null {
  if (!body || typeof body !== 'object') return null
  const { flags, payloads } = body as { flags?: unknown; payloads?: unknown }
  if (!flags || typeof flags !== 'object' || Array.isArray(flags)) return null
  const snapshot: Snapshot = { flags: {}, payloads: {} }
  for (const [key, value] of Object.entries(flags)) {
    if (typeof value === 'boolean' || typeof value === 'string') snapshot.flags[key] = value
  }
  if (payloads && typeof payloads === 'object' && !Array.isArray(payloads)) {
    for (const [key, value] of Object.entries(payloads)) {
      if (value !== null && value !== undefined) snapshot.payloads[key] = value
    }
  }
  return snapshot
}

function variantOf(value: FlagValue | undefined): string | null {
  if (typeof value === 'string') return value
  return value === true ? 'true' : null
}

export interface ExperimentsDeps {
  storage: AppwinStorage
  /**
   * `GET /api/sdk/v1/flags`. The browser revalidates it with the server's ETag on its own
   * (`cache: 'no-cache'`): an `If-None-Match` set by hand would need a CORS preflight the SDK
   * routes do not allow.
   */
  fetchFlags: () => Promise<unknown>
  /** Where `experiment_exposure` goes: the event pipeline. */
  emit: (name: string, props: AnalyticsProps) => void
  /** How long the very first load waits for the answer before falling back. */
  firstLoadWaitMs?: number
}

/**
 * The A/B tests the dashboard runs on this site, read where the site decides what to show (an
 * onboarding, a paywall). Reached as `appwin.experiments`.
 *
 * Values come from the server when `createAppwin` runs and are frozen for the page load: a
 * screen never switches variant under the visitor's eyes, and a change made in the dashboard
 * applies at the next load. The very first visit waits about 1.5 s for the answer, then falls
 * back to your default. Offline, on an error or for an unknown key, every read resolves to
 * `null`: keep your own default (the control) for that case.
 *
 * The first read of a key records an exposure, and every event sent while the visitor is in a
 * test carries `$feature/<key> = <variant>`, so read the variant only where the visitor
 * actually reaches the tested screen.
 *
 * ```ts
 * const variant = await appwin.experiments.variant('paywall_q4')
 * if (variant === 'test') showNewPaywall()
 * else showCurrentPaywall()
 * ```
 */
export interface AppwinExperiments {
  /**
   * The variant of `key` for this visitor: the variant key of a multivariate flag, `'true'` for
   * a boolean flag that is on, `null` otherwise (not in the test, unknown key, offline).
   */
  variant(key: string): Promise<string | null>
  /**
   * The JSON payload of the variant this visitor is in. `null` when the visitor is not in the
   * test or when its variant has no payload. The payload is not validated: pass `parse` to check
   * its shape, and return `null` from it to reject one.
   *
   * ```ts
   * const config = await appwin.experiments.config<PaywallConfig>('paywall_q4')
   * ```
   */
  config<T = unknown>(key: string, parse?: (payload: unknown) => T | null): Promise<T | null>
}

/** The A/B tests of this page load (AB-2): cached in storage, frozen for the load. */
export class Experiments implements AppwinExperiments {
  private session: Snapshot | null = null
  private readonly exposed = new Set<string>()
  private readonly refresh: Promise<void>
  private readonly deps: ExperimentsDeps

  constructor(deps: ExperimentsDeps) {
    this.deps = deps
    this.session = this.readCache()
    this.refresh = this.load()
  }

  private readCache(): Snapshot | null {
    const raw = this.deps.storage.get(CACHE_KEY)
    if (!raw) return null
    try {
      return parseFlags(JSON.parse(raw))
    } catch {
      return null
    }
  }

  private async load(): Promise<void> {
    let body: unknown
    try {
      body = await this.deps.fetchFlags()
    } catch {
      this.freeze(EMPTY)
      return
    }
    const snapshot = parseFlags(body)
    if (!snapshot) {
      this.freeze(EMPTY)
      return
    }
    this.deps.storage.set(CACHE_KEY, JSON.stringify(body))
    this.freeze(snapshot)
  }

  /** The first answer wins; later ones wait for the next load. */
  private freeze(candidate: Snapshot): Snapshot {
    this.session ??= candidate
    return this.session
  }

  private async current(): Promise<Snapshot> {
    if (this.session) return this.session
    const wait = this.deps.firstLoadWaitMs ?? 1_500
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.refresh, new Promise<void>((resolve) => (timer = setTimeout(resolve, wait)))])
    clearTimeout(timer)
    return this.freeze(EMPTY)
  }

  async variant(key: string): Promise<string | null> {
    const variant = variantOf((await this.current()).flags[key])
    if (variant !== null) this.exposeOnce(key, variant)
    return variant
  }

  async config<T = unknown>(key: string, parse?: (payload: unknown) => T | null): Promise<T | null> {
    const snapshot = await this.current()
    const variant = variantOf(snapshot.flags[key])
    if (variant === null) return null
    this.exposeOnce(key, variant)
    const payload = snapshot.payloads[key]
    if (payload === undefined) return null
    if (!parse) return payload as T
    try {
      return parse(payload)
    } catch {
      return null
    }
  }

  private exposeOnce(key: string, variant: string): void {
    if (this.exposed.has(key)) return
    this.exposed.add(key)
    this.deps.emit(EXPOSURE_EVENT, { key, variant })
  }

  /** `$feature/<key> = <variant>` for each flag this visitor is in; empty until frozen. */
  featureProps(): AnalyticsProps {
    const props: AnalyticsProps = {}
    for (const [key, value] of Object.entries(this.session?.flags ?? {})) {
      const feature: AnalyticsValue | null = typeof value === 'string' ? value : value === true ? true : null
      if (feature !== null) props[`$feature/${key}`] = feature
    }
    return props
  }
}
