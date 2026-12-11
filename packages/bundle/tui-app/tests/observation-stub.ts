/** Fake Session observations for specs that stub the session query engine on a fixed log cut. */

/** Observation fields a spec wants its fake cut to carry beside the events. */
export interface ObservedCutFields {
  readonly header?: unknown
  readonly projections?: unknown
  readonly persistedEventCount?: unknown
}

/** One fake cut event: its sequence number plus whatever payload the spec scripts. */
export interface ObservedCutEvent {
  readonly seq: number
  readonly [field: string]: unknown
}

/**
 * Build the fields one fake `observeSession` resolves over a fixed event log.
 * The app reads the cut through `data.readEvents(0, cursor + 1)`, so the stub
 * carries both the last event's sequence number and that read face.
 * @param events - the cut's events in log order, each with its sequence number.
 * @param fields - header, projection, or persisted-count fields the spec asserts on.
 * @returns the observation fields, minus its disposal.
 */
export function observedCut(
  events: readonly ObservedCutEvent[],
  fields: ObservedCutFields = {},
): Record<string, unknown> {
  return {
    ...fields,
    events,
    cursor: events.at(-1)?.seq ?? -1,
    data: {
      readEvents: (from: number = 0, toExclusive: number = events.length): Promise<readonly unknown[]> =>
        Promise.resolve(events.slice(from, toExclusive)),
    },
  }
}
