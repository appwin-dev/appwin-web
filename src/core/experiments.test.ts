import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ConsentStore } from '../analytics/consent.ts'
import { EventQueue } from '../analytics/event-queue.ts'
import { Pipeline } from '../analytics/pipeline.ts'
import { SessionTracker } from '../analytics/session-tracker.ts'
import { fakeClock, fakeStorage } from '../analytics/test-helpers.ts'
import type { AnalyticsProps } from '../analytics/types.ts'
import { isCustomEventName } from '../analytics/validation.ts'
import { Experiments, EXPOSURE_EVENT } from './experiments.ts'

const control = { flags: { paywall_q4: 'control', beta: true, off: false } }
const test = { flags: { paywall_q4: 'test' }, payloads: { paywall_q4: { title: 'Essai gratuit', trial: true } } }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function make(options: { cached?: unknown; fetch?: () => Promise<unknown>; waitMs?: number } = {}) {
  const storage = fakeStorage()
  if (options.cached !== undefined) storage.set('experiments', JSON.stringify(options.cached))
  const emitted: Array<[string, AnalyticsProps]> = []
  const experiments = new Experiments({
    storage,
    fetchFlags: options.fetch ?? (() => Promise.reject(new Error('offline'))),
    emit: (name, props) => void emitted.push([name, props]),
    ...(options.waitMs !== undefined ? { firstLoadWaitMs: options.waitMs } : {}),
  })
  return { experiments, storage, emitted }
}

describe('Experiments', () => {
  it('freezes on the cache and refreshes it for the next load', async () => {
    const { experiments, storage } = make({ cached: control, fetch: async () => test })
    assert.equal(await experiments.variant('paywall_q4'), 'control')
    await sleep(10)
    assert.equal(await experiments.variant('paywall_q4'), 'control')
    assert.deepEqual(JSON.parse(storage.get('experiments')!), test)

    const next = new Experiments({ storage, fetchFlags: () => new Promise(() => {}), emit: () => {} })
    assert.equal(await next.variant('paywall_q4'), 'test')
  })

  it('waits for the answer on the very first load', async () => {
    const { experiments } = make({ fetch: () => sleep(50).then(() => test) })
    assert.equal(await experiments.variant('paywall_q4'), 'test')
  })

  it('falls back after the wait and stays on the default for the load', async () => {
    const { experiments, storage } = make({ fetch: () => sleep(200).then(() => test), waitMs: 20 })
    assert.equal(await experiments.variant('paywall_q4'), null)
    await sleep(250)
    assert.equal(await experiments.variant('paywall_q4'), null)
    assert.deepEqual(JSON.parse(storage.get('experiments')!), test)
  })

  it('answers null offline, and the cached variant when there is one', async () => {
    assert.equal(await make().experiments.variant('paywall_q4'), null)
    assert.equal(await make().experiments.config('paywall_q4'), null)
    assert.equal(await make({ cached: control }).experiments.variant('paywall_q4'), 'control')
  })

  it('answers null for an unknown key, an off flag and a malformed body', async () => {
    const { experiments } = make({ cached: control })
    assert.equal(await experiments.variant('nope'), null)
    assert.equal(await experiments.variant('off'), null)
    assert.equal(await experiments.variant('beta'), 'true')

    const broken = make({ fetch: async () => '<html>' })
    assert.equal(await broken.experiments.variant('paywall_q4'), null)
    assert.equal(broken.storage.get('experiments'), null)
  })

  it('reads the payload, and tolerates a server that does not send one', async () => {
    const { experiments } = make({ cached: test })
    assert.deepEqual(await experiments.config('paywall_q4'), { title: 'Essai gratuit', trial: true })
    assert.equal(await experiments.config('paywall_q4', () => null), null)
    assert.equal(
      await experiments.config('paywall_q4', () => {
        throw new Error('bad shape')
      }),
      null,
    )
    const bare = make({ cached: control }).experiments
    assert.equal(await bare.config('paywall_q4'), null)
    assert.equal(await bare.variant('paywall_q4'), 'control')
  })

  it('sends one exposure per key and per load', async () => {
    const { experiments, emitted } = make({ cached: test })
    await experiments.variant('paywall_q4')
    await experiments.variant('paywall_q4')
    await experiments.config('paywall_q4')
    await experiments.variant('unknown')
    assert.deepEqual(emitted, [[EXPOSURE_EVENT, { key: 'paywall_q4', variant: 'test' }]])
  })

  it('reserves the exposure name, so a site cannot forge one with track', () => {
    assert.equal(isCustomEventName(EXPOSURE_EVENT), false)
  })

  it('lists the $feature props of the flags the visitor is in', () => {
    assert.deepEqual(make({ cached: control }).experiments.featureProps(), {
      '$feature/paywall_q4': 'control',
      '$feature/beta': true,
    })
    assert.deepEqual(make({ fetch: () => new Promise(() => {}) }).experiments.featureProps(), {})
  })

  it('stamps every event the pipeline queues', () => {
    const storage = fakeStorage()
    const clock = fakeClock()
    const queue = new EventQueue(fakeStorage(), 100)
    const pipeline = new Pipeline({
      queue,
      sessions: new SessionTracker(storage, { timeoutMs: 1_000, maxAgeMs: 10_000, now: clock.now }),
      consent: new ConsentStore(storage),
      send: async () => 'ok',
      now: clock.now,
      featureProps: () => ({ '$feature/paywall_q4': 'test' }),
    })
    pipeline.enqueue('purchase', { props: { plan: 'pro' } })
    pipeline.enqueue(EXPOSURE_EVENT, { props: { key: 'paywall_q4' } })
    const events = queue.nextBatch({ maxEvents: 10, maxBytes: 60_000 })
    assert.ok(events.length >= 3)
    for (const event of events) assert.equal(event.props?.['$feature/paywall_q4'], 'test', event.name)
    assert.equal(events.find((e) => e.name === 'purchase')?.props?.plan, 'pro')
  })
})
