/**
 * The one member of the Workers runtime module this package uses.
 *
 * Declared here rather than by installing `@cloudflare/workers-types` into the
 * build: those types replace the global `Request`, `Response` and `fetch`
 * declarations, which would let Workers-only globals compile in the Node code
 * this package also ships. The adapter needs one function; it declares one.
 * The module is never bundled — `tsup.config.ts` keeps `cloudflare:*` external,
 * and workerd resolves it at runtime.
 */
declare module 'cloudflare:workers' {
  export function waitUntil(promise: Promise<unknown>): void;
}
