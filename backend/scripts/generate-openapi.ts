process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://x';
process.env.APP_DATABASE_URL = process.env.APP_DATABASE_URL ?? 'postgres://x';
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'x'.repeat(32);

import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

extendZodWithOpenApi(z);

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const modules = [
  'admin', 'auth', 'automation', 'bots', 'channels', 'conversations',
  'groups', 'media', 'reactions', 'scheduled', 'settings', 'status',
  'users', 'wallets',
];

import { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';

const registry = new OpenAPIRegistry();

// Error envelope mirrors the code-only REST contract.
registry.register('ErrorEnvelope', z.object({
  error: z.object({
    code: z.string(),
    details: z.unknown().optional(),
  }),
}));

for (const mod of modules) {
  const ns = await import(`../src/modules/${mod}/schemas.js`);
  for (const [name, value] of Object.entries(ns)) {
    if (value && typeof value === 'object' && '_def' in (value as object)) {
      registry.register(`${mod.charAt(0).toUpperCase() + mod.slice(1)}${name}`, value as z.ZodTypeAny);
    }
  }
}

const generator = new OpenApiGeneratorV31(registry.definitions);
const document = generator.generateDocument({
  openapi: '3.1.0',
  info: {
    title: 'Lynk Backend API',
    version: '0.1.0',
    description:
      'REST API. Responses are code-only: errors are { error: { code, details? } } with no human-readable text. ' +
      'Paths are registered per module under /api/v1; this document currently ships the component schemas ' +
      '(generated from src/modules/*/schemas.ts). Route-level path docs are a follow-up.',
  },
  servers: [{ url: '/api/v1' }],
});

const out = resolve(root, 'openapi.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(document, null, 2));
console.log(`Wrote ${out} with ${Object.keys(document.components?.schemas ?? {}).length} schemas`);
