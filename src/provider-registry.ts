/**
 * Cross-module-instance storage for provider singletons.
 *
 * Bundlers can compile a framework's instrumentation entry separately from
 * application code, producing two copies of the same module. A provider
 * assigned in one copy then reads as `undefined` in the other, and every record
 * is dropped with no error — indistinguishable from a working pipeline.
 *
 * `Symbol.for` resolves to the same key across module copies in a process, so
 * storing here is immune to that split regardless of how the host bundles. It is
 * also what makes shipping ESM and CJS side by side safe: the two copies of this
 * module share one registry rather than each initialising its own providers.
 *
 * The major version is part of the key on purpose. The symbol registry is global
 * to the process, so without it two major versions of this package — one direct,
 * one transitive — would share a registry and overwrite each other's providers,
 * which is precisely the failure this file exists to prevent.
 */
const REGISTRY_KEY = Symbol.for('@er1c/observability:v1');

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
