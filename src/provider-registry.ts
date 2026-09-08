/**
 * Cross-module-instance storage for provider singletons.
 *
 * Bundlers can compile a framework's instrumentation entry separately from
 * application code, producing two copies of the same module. A provider
 * assigned in one copy then reads as `undefined` in the other, and every record
 * is dropped with no error — indistinguishable from a working pipeline.
 *
 * `Symbol.for` resolves to the same key across module copies in a process, so
 * storing here is immune to that split regardless of how the host bundles.
 */
const REGISTRY_KEY = Symbol.for('matchig.observability.registry');

type Registry = Record<string, unknown>;

type RegistryHolder = { [REGISTRY_KEY]?: Registry };

const holder = globalThis as unknown as RegistryHolder;

const registry = (): Registry => {
  if (!holder[REGISTRY_KEY]) holder[REGISTRY_KEY] = {};
  return holder[REGISTRY_KEY];
};

export const getRegistered = <T>(key: string): T | undefined => registry()[key] as T | undefined;

export const setRegistered = <T>(key: string, value: T | undefined): void => {
  if (value === undefined) {
    delete registry()[key];
    return;
  }
  registry()[key] = value;
};
