// Programmatic API for other tools (e.g. Cappy's installer) to register their
// own ports for remote reachability, without either side depending on the
// other's internals — see registry.ts for the actual read/write logic.
export { registerService, unregisterService, listServices, getService } from './registry';
export type { ServiceDef } from './types';
