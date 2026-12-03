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

// Global lookup from a schema export name to its registered OpenAPI component name.
const schemaNameToComponent = new Map<string, string>();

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
      const component = `${mod.charAt(0).toUpperCase() + mod.slice(1)}${name}`;
      registry.register(component, value as z.ZodTypeAny);
      if (!schemaNameToComponent.has(name)) schemaNameToComponent.set(name, component);
    }
  }
}

// ---------------------------------------------------------------------------
// Route-level paths: scan each module's route files for app.<method>('path', ...)
// and link any xxxSchema.parse(request.*) calls found in that handler.
// ---------------------------------------------------------------------------
import { readFileSync, readdirSync } from 'node:fs';

const paths: Record<string, any> = {};
const methodMap: Record<string, string> = { get: 'get', post: 'post', patch: 'patch', put: 'put', delete: 'delete' };

function ensurePath(p: string) {
  if (!paths[p]) paths[p] = {};
}

function schemaRef(name: string | undefined): any {
  if (!name) return undefined;
  const comp = schemaNameToComponent.get(name);
  return comp ? { $ref: `#/components/schemas/${comp}` } : undefined;
}

const routeFiles: string[] = [];
for (const mod of modules) {
  const dir = resolve(root, 'src', 'modules', mod);
  try {
    for (const f of readdirSync(dir)) {
      if (f.endsWith('routes.ts') || f.endsWith('api.ts')) routeFiles.push(resolve(dir, f));
    }
  } catch {
    // ignore
  }
}

for (const file of routeFiles) {
  const text = readFileSync(file, 'utf8');
  const re = /app\.(get|post|patch|put|delete)\s*\(\s*['"]([^'"]+)['"]/g;
  const matches: { method: string; path: string; index: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    matches.push({ method: m[1], path: m[2], index: m.index });
  }
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const start = cur.index;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const slice = text.slice(start, end);

    // path params
    const params: any[] = [];
    const paramNames = [...cur.path.matchAll(/:(\w+)/g)].map((x) => x[1]);
    for (const name of paramNames) {
      params.push({ name, in: 'path', required: true, schema: { type: 'string' } });
    }

    // find schema usage in this handler slice
    let bodySchema: string | undefined;
    let querySchema: string | undefined;
    let paramsSchema: string | undefined;
    for (const sm of slice.matchAll(/(\w+Schema)\.parse\(request\.(body|query|params)\)/g)) {
      const schemaName = sm[1];
      const where = sm[2];
      if (where === 'body' && !bodySchema) bodySchema = schemaName;
      if (where === 'query' && !querySchema) querySchema = schemaName;
      if (where === 'params' && !paramsSchema) paramsSchema = schemaName;
    }
    // fallback: params schema may be parsed via request.params without schema var

    ensurePath(cur.path);
    const method = methodMap[cur.method];
    const op: any = {
      responses: {
        '200': { description: 'Success' },
        '400': { description: 'Bad request', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } } },
        '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } } },
        '403': { description: 'Forbidden', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } } },
        '404': { description: 'Not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } } },
      },
    };
    if (params.length) op.parameters = params;
    const bodyRef = schemaRef(bodySchema);
    if (bodyRef) {
      op.requestBody = { required: true, content: { 'application/json': { schema: bodyRef } } };
    }
    const queryRef = schemaRef(querySchema);
    if (queryRef) {
      if (!op.parameters) op.parameters = [];
      op.parameters.push({ name: 'query', in: 'query', required: false, schema: queryRef });
    }
    paths[cur.path][method] = op;
  }
}

// health endpoint
ensurePath('/health');
paths['/health'].get = { responses: { '200': { description: 'Health' } } };

const generator = new OpenApiGeneratorV31(registry.definitions);
const document = generator.generateDocument({
  openapi: '3.1.0',
  info: {
    title: 'Lynk Backend API',
    version: '0.1.0',
    description:
      'REST API. Responses are code-only: errors are { error: { code, details? } } with no human-readable text. ' +
      'Paths are generated by scanning route registrations and linking the Zod schemas each handler parses.',
  },
  servers: [{ url: '/api/v1' }],
});
document.paths = paths;

const out = resolve(root, 'openapi.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(document, null, 2));
console.log(`Wrote ${out} with ${Object.keys(document.components?.schemas ?? {}).length} schemas`);
