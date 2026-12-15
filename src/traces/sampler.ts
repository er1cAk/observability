import { SpanKind } from '@opentelemetry/api';
import type { Attributes, Context, Link } from '@opentelemetry/api';
import { ParentBasedSampler, SamplingDecision } from '@opentelemetry/sdk-trace';
import type { Sampler, SamplingResult } from '@opentelemetry/sdk-trace';
import { ATTR_HTTP_ROUTE } from '@opentelemetry/semantic-conventions';

const RECORD: SamplingResult = { decision: SamplingDecision.RECORD_AND_SAMPLED };
const DROP: SamplingResult = { decision: SamplingDecision.NOT_RECORD };

/**
 * The attribute carrying the requested path at span-creation time.
 *
 * Deliberately the legacy `http.target` rather than the current
 * `url.path`/`http.route`: this is read from spans *another library* creates,
 * so what matters is what that library actually emits, not what the current
 * semantic conventions prefer. Next.js sets `http.target` (see the comment on
 * `createTraceSampler`), and a sampler keyed on the newer name would silently
 * never match.
 */
const ATTR_HTTP_TARGET = 'http.target';

/** `/signin?reason=expired` and `/signin` are the same route for this purpose. */
const pathOf = (target: string): string => target.split(/[?#]/)[0] ?? target;

const readPath = (attributes: Attributes): string | undefined => {
  const target = attributes[ATTR_HTTP_TARGET] ?? attributes[ATTR_HTTP_ROUTE];
  return typeof target === 'string' ? pathOf(target) : undefined;
};

export interface TraceSamplerOptions {
  /** Returns true for request paths whose traces should never be exported. */
  ignorePath?: (path: string) => boolean;
  /**
   * Decides root spans that `ignorePath` lets through — a ratio sampler, for
   * example. Absent means record them all.
   */
  root?: Sampler;
}

/**
 * Drop whole traces for request paths that carry no diagnostic value.
 *
 * Why a sampler rather than a filter at export time: a sampler runs *before the
 * span exists*, and an unsampled span propagates `traceFlags: NONE` to
 * everything started underneath it. So refusing one root request span also
 * refuses every child any library would have created inside it — framework
 * internals, auth plumbing, the lot — without this package needing to know that
 * those libraries exist. Filtering at `onEnd` cannot do that: children end
 * before their parent, so by the time the root reveals which route it was, its
 * children have already been handed to the exporter.
 *
 * Two properties of Next.js's request span decide the shape of this (verified
 * in `next/dist/server/base-server.js`, Next 16):
 *
 *   tracer.trace(BaseServerSpan.handleRequest, {
 *     spanName: `${method}`,                                   // just "GET"
 *     kind: SpanKind.SERVER,
 *     attributes: { 'http.method': …, 'http.target': req.url }, // the path
 *   }, … .finally(() => span.updateName(`${method} ${route}`)))  // renamed at the END
 *
 * The readable name — `GET /signin/page` — is only assigned once the request
 * has finished, which is *after* sampling. Keying on the span name would
 * therefore match nothing at all while looking entirely correct. `http.target`
 * is present at creation, so that is what this reads.
 */
export const createTraceSampler = (options: TraceSamplerOptions): Sampler => {
  const root: Sampler = {
    // `links`, the interface's sixth parameter, is omitted rather than
    // underscore-prefixed: a trailing unused argument trips the lint rule, and
    // an implementation may take fewer parameters than the interface declares.
    shouldSample: (
      context: Context,
      traceId: string,
      spanName: string,
      spanKind: SpanKind,
      attributes: Attributes,
      links: Link[]
    ): SamplingResult => {
      const delegate = (): SamplingResult =>
        options.root
          ? options.root.shouldSample(context, traceId, spanName, spanKind, attributes, links)
          : RECORD;

      // Only inbound requests carry a route worth denylisting. Restricting to
      // SERVER keeps a client span that happens to carry `http.target` — an
      // outbound call to our own `/` — from taking its whole trace down.
      if (!options.ignorePath || spanKind !== SpanKind.SERVER) return delegate();

      const path = readPath(attributes);
      // No path attribute means this is not an HTTP root at all: the synthetic
      // roots `recordSpan({ asRoot })` emits for workflow runs land here, and
      // dropping those would delete exactly the traces worth keeping.
      if (path === undefined) return delegate();

      return options.ignorePath(path) ? DROP : delegate();
    },
    toString: () => `IgnorePathSampler{${options.root?.toString() ?? 'AlwaysOn'}}`,
  };

  /**
   * `ParentBased` is what makes the drop inherit, and every default matters:
   *
   * - `localParentNotSampled` → AlwaysOff: children of a dropped root die too.
   *   This is the entire mechanism.
   * - `remoteParentSampled` → AlwaysOn: `withSpan({ traceFrom })` fabricates a
   *   remote parent with `TraceFlags.SAMPLED` to stitch a workflow together
   *   across invocations (see `traces/span.ts`). Overriding this would silently
   *   drop every Inngest trace.
   */
  return new ParentBasedSampler({ root });
};
