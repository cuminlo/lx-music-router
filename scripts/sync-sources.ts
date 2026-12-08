import fs from 'node:fs';
import path from 'node:path';

interface RegistryEntry {
  id: string;
  name: string;
  file: string;
  sourceUrl: string;
  origin: string;
  enabled: boolean;
}

interface Registry {
  providers: RegistryEntry[];
}

async function main(): Promise<void> {
  const root = process.cwd();
  const registryPath = path.join(root, 'sources/registry.json');
  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8')) as Registry;

  for (const item of registry.providers) {
    if (!item.enabled || !item.sourceUrl) continue;
    const target = path.join(root, item.file);
    try {
      const resp = await fetch(item.sourceUrl, { signal: AbortSignal.timeout(10_000) });
      if (!resp.ok) {
        console.warn(`[sync] skip ${item.id}: HTTP ${resp.status}`);
        continue;
      }
      const text = await resp.text();
      if (text.length < 100 || (!text.includes('@name') && !text.includes('lx'))) {
        console.warn(`[sync] skip ${item.id}: unexpected payload`);
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text, 'utf8');
      console.log(`[sync] updated ${item.id} (${text.length} bytes)`);
    } catch (err) {
      console.warn(`[sync] failed ${item.id}:`, err instanceof Error ? err.message : err);
    }
  }
}

void main();
