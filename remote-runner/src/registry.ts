import fs from 'fs';
import path from 'path';
import os from 'os';
import type { ServiceDef } from './types';

const DEFAULT_CONFIG_PATH = path.join(os.homedir(), '.remote-runner', 'services.json');

interface RegistryFile {
  services: ServiceDef[];
}

// configPath is overridable (defaults to ~/.remote-runner/services.json) so
// tests can round-trip against a temp file instead of the real one.

export function readRegistry(configPath = DEFAULT_CONFIG_PATH): RegistryFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return { services: Array.isArray(parsed?.services) ? parsed.services : [] };
  } catch {
    return { services: [] };
  }
}

function writeRegistry(file: RegistryFile, configPath = DEFAULT_CONFIG_PATH): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(file, null, 2) + '\n');
}

export function listServices(configPath = DEFAULT_CONFIG_PATH): ServiceDef[] {
  return readRegistry(configPath).services;
}

export function getService(name: string, configPath = DEFAULT_CONFIG_PATH): ServiceDef | undefined {
  return readRegistry(configPath).services.find(s => s.name === name);
}

// Upsert by name — registering an already-known service updates its definition in place.
export function registerService(def: ServiceDef, configPath = DEFAULT_CONFIG_PATH): void {
  const file = readRegistry(configPath);
  const idx = file.services.findIndex(s => s.name === def.name);
  if (idx >= 0) file.services[idx] = def;
  else file.services.push(def);
  writeRegistry(file, configPath);
}

export function unregisterService(name: string, configPath = DEFAULT_CONFIG_PATH): boolean {
  const file = readRegistry(configPath);
  const before = file.services.length;
  file.services = file.services.filter(s => s.name !== name);
  writeRegistry(file, configPath);
  return file.services.length < before;
}
