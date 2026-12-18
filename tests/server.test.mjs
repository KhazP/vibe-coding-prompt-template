import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

import { createProjectStore } from '../lib/storage.mjs';
import { createRateLimiter, isSafeHttpUrl, isValidId, safeSlug, validateTaskInput } from '../lib/validation.mjs';
import { buildProjectFiles, exportProjectJson, exportProjectMarkdown, exportProjectZip } from '../lib/export.mjs';
import { ensurePrdMetaBlock, ensureTechMetaBlock, extractArchitectureDiagram } from '../lib/templates.mjs';
import { createAppServer } from '../server.mjs';
import { parsePrdMeta, parseTechMeta } from '../cli/dist/core/meta.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function makeTempDir(prefix = 'apf-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function startTestServer(opts = {}) {
  const dataDir = makeTempDir('apf-srv-');
  const { server } = createAppServer({ rootDir: ROOT, dataDir, ...opts });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    dataDir,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

test('validation helpers reject unsafe ids, URLs, and invalid task statuses', () => {
  assert.equal(isValidId('abc-123_XYZ'), true);
  assert.equal(isValidId('../etc'), false);
  assert.equal(isValidId('a/b'), false);
  assert.equal(isValidId('ab'), false);

  assert.equal(isSafeHttpUrl('https://example.com/docs'), true);
  assert.equal(isSafeHttpUrl('http://localhost:3000'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>'), false);

  assert.equal(safeSlug('My Cool App! v2'), 'My-Cool-App-v2');
  assert.throws(() => validateTaskInput({ title: 'Test', status: 'InventedStatus' }));
});

test('rate limiter enforces window and returns retryAfterSec', () => {
  const check = createRateLimiter({ windowMs: 10_000, max: 2 });
  assert.equal(check('ip-1').allowed, true);
  assert.equal(check('ip-1').allowed, true);
  const blocked = check('ip-1');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
  assert.equal(check('ip-2').allowed, true);
});

test('storage persists projects, versions documents, restores history, and ignores malformed files', () => {
  const dataDir = makeTempDir();
  try {
    const store = createProjectStore(dataDir);
    const created = store.createProject({
      name: 'Client Portal',
      idea: { rawIdea: 'Manage invoices and clients.', platform: 'Web', experience: 'Developer' },
    });
    assert.ok(created.id);
    assert.equal(created.status, 'idea');

    // Inject malformed JSON file in projects dir — listProjects should survive gracefully
    writeFileSync(join(store.projectsDir, 'bad-file-1234.json'), '{not-valid-json', 'utf8');

    const v1 = store.saveDocument(created.id, 'brief', { content: '# Brief v1', source: 'user', label: 'First draft' });
    assert.equal(v1.documents.brief.version, 1);
    assert.equal(v1.status, 'brief');

    const v2 = store.saveDocument(created.id, 'brief', { content: '# Brief v2', source: 'ai', label: 'Updated draft' });
    assert.equal(v2.documents.brief.version, 2);
    assert.equal(v2.documents.brief.versions.length, 1);
    assert.equal(v2.documents.brief.versions[0].content, '# Brief v1');

    const restored = store.restoreDocumentVersion(created.id, 'brief', 1);
    assert.equal(restored.documents.brief.version, 3);
    assert.equal(restored.documents.brief.content, '# Brief v1');

    // Reload from a fresh store instance to confirm disk persistence
    const store2 = createProjectStore(dataDir);
    const listed = store2.listProjects();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].name, 'Client Portal');

    assert.throws(() => store2.getProject('../secret'));
    store2.deleteProject(created.id);
    assert.equal(store2.listProjects().length, 0);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('PRD and Tech Design exports satisfy the real vibeworkflow CLI metadata parsers', () => {
  const project = {
    id: 'test-project-1',
    name: 'FieldDesk',
    status: 'architecture',
    createdAt: '2026-12-18T10:00:00.000Z',
    updatedAt: '2026-12-18T10:15:00.000Z',
    idea: {
      rawIdea: 'A scheduling and invoicing app for small service businesses.',
      targetAudience: 'Small trade businesses',
      platform: 'Web',
      experience: 'Developer',
    },
    documents: {
      brief: { content: '## Product Overview\nFieldDesk MVP.', version: 1 },
      research: { content: '## Hypotheses\nValidate pricing.', version: 1, sources: [] },
      prd: ensurePrdMetaBlock('# PRD\n\n## Executive Summary\nFieldDesk.', {
        name: 'FieldDesk',
        idea: { rawIdea: 'Scheduling and invoicing.', targetAudience: 'Small businesses' },
      }),
      architecture: {
        ...ensureTechMetaBlock('# Architecture\n\n```mermaid\nflowchart TD\nA[Web] --> B[API]\n```', {
          name: 'FieldDesk',
          idea: { platform: 'Web' },
        }),
        diagram: 'flowchart TD\nA[Web] --> B[API]',
      },
    },
    tasks: [
      { id: 't1', title: 'Setup repo', description: 'Init project', priority: 'P0', phase: 'Project setup', dependencies: [], acceptanceCriteria: ['npm run build succeeds'], complexity: 'S', status: 'Completed' },
      { id: 't2', title: 'Build API', description: 'REST endpoints', priority: 'P0', phase: 'Database and backend', dependencies: ['Setup repo'], acceptanceCriteria: ['CRUD tests pass'], complexity: 'M', status: 'In Progress' },
    ],
    decisions: [{ id: 'd1', title: 'Keep server minimal', decision: 'Node.js HTTP', rationale: 'Zero extra runtime bloat', createdAt: '2026-12-18T10:05:00.000Z' }],
    notes: 'Prefer zero runtime dependencies where practical.',
    progress: { completedStages: 6, totalStages: 6, taskCounts: { completed: 1, inProgress: 1, blocked: 0, notStarted: 0 } },
  };

  assert.equal(extractArchitectureDiagram(project.documents.architecture.content), 'flowchart TD\nA[Web] --> B[API]');

  const files = buildProjectFiles(project);
  assert.ok(files['vibe.project.json']);
  assert.ok(files['AGENTS.md']);
  assert.ok(files['MEMORY.md']);
  assert.ok(files['docs/ROADMAP.md']);

  const prdMeta = parsePrdMeta(files['docs/PRD-FieldDesk-MVP.md']);
  const techMeta = parseTechMeta(files['docs/TechDesign-FieldDesk-MVP.md']);
  assert.ok(prdMeta, 'PRD metadata should parse cleanly via vibeworkflow CLI parser');
  assert.equal(prdMeta.appName, 'FieldDesk');
  assert.ok(techMeta, 'Tech Design metadata should parse cleanly via vibeworkflow CLI parser');
  assert.equal(techMeta.appName, 'FieldDesk');

  const jsonExport = JSON.parse(exportProjectJson(project));
  assert.equal(jsonExport.project.name, 'FieldDesk');

  const mdExport = exportProjectMarkdown(project);
  assert.ok(mdExport.includes('docs/PRD-FieldDesk-MVP.md'));

  const zipBuf = exportProjectZip(project);
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50, 'ZIP should start with PK\\x03\\x04 local file header');
  assert.ok(zipBuf.length > 500);
});

test('HTTP server API supports CRUD, persistence, missing-key failure, exports, security blocks, and preserved routes', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const srv = await startTestServer({ aiRateLimitMax: 2 });

  try {
    // 1. Status never leaks secrets and reports aiConfigured=false
    const statusRes = await fetch(`${srv.baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.aiConfigured, false);
    assert.equal(statusBody.cliAvailable, true);
    assert.ok(!('apiKey' in statusBody));

    // 2. Create project
    const createRes = await fetch(`${srv.baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Booking Buddy',
        idea: { rawIdea: 'Appointments and invoicing for local salons.', platform: 'Web', experience: 'In Between' },
      }),
    });
    assert.equal(createRes.status, 201);
    const { project } = await createRes.json();
    assert.equal(project.name, 'Booking Buddy');

    // 3. Edit document and verify version history
    const docRes = await fetch(`${srv.baseUrl}/api/projects/${project.id}/documents/brief`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '## Product Overview\nSalon booking app.' }),
    });
    assert.equal(docRes.status, 200);
    const docBody = await docRes.json();
    assert.equal(docBody.project.documents.brief.version, 1);

    // 4. Add and update task
    const taskRes = await fetch(`${srv.baseUrl}/api/projects/${project.id}/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Design schema', priority: 'P0', phase: 'Database and backend', complexity: 'S' }),
    });
    assert.equal(taskRes.status, 201);
    const { task } = await taskRes.json();

    const patchTaskRes = await fetch(`${srv.baseUrl}/api/projects/${project.id}/tasks/${task.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Completed' }),
    });
    assert.equal(patchTaskRes.status, 200);
    const patchedBody = await patchTaskRes.json();
    assert.equal(patchedBody.project.progress.taskCounts.completed, 1);

    // 5. Missing GEMINI_API_KEY fails honestly with 503 (never fakes output)
    const genRes1 = await fetch(`${srv.baseUrl}/api/projects/${project.id}/generate/brief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stream: true }),
    });
    assert.equal(genRes1.status, 503);
    const genErr = await genRes1.json();
    assert.match(genErr.error, /GEMINI_API_KEY/);

    // 6. Rate limiter triggers 429 on AI endpoints
    await fetch(`${srv.baseUrl}/api/projects/${project.id}/generate/brief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const genRes3 = await fetch(`${srv.baseUrl}/api/projects/${project.id}/generate/brief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(genRes3.status, 429);
    assert.ok(genRes3.headers.get('retry-after'));

    // 7. Export formats
    const zipRes = await fetch(`${srv.baseUrl}/api/projects/${project.id}/export?format=zip`);
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    const zipBytes = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipBytes.readUInt32LE(0), 0x04034b50);

    const jsonRes = await fetch(`${srv.baseUrl}/api/projects/${project.id}/export?format=json`);
    assert.equal(jsonRes.status, 200);
    assert.equal((await jsonRes.json()).project.id, project.id);

    const mdRes = await fetch(`${srv.baseUrl}/api/projects/${project.id}/export?format=markdown`);
    assert.equal(mdRes.status, 200);
    assert.match(await mdRes.text(), /Booking Buddy/);

    // 8. Security & preserved routes
    for (const badPath of ['/raw/.env', '/raw/.data/projects/x.json', '/raw/../../etc/passwd', '/api/projects/..%2Fetc']) {
      const r = await fetch(`${srv.baseUrl}${badPath}`);
      assert.ok(r.status === 400 || r.status === 404, `Expected 400/404 for ${badPath}, got ${r.status}`);
    }
    for (const okPath of ['/', '/repo', '/examples/first-project/', '/api/cli-help', '/view?file=part1-deepresearch.md']) {
      const r = await fetch(`${srv.baseUrl}${okPath}`);
      assert.equal(r.status, 200, `Expected 200 for ${okPath}, got ${r.status}`);
    }
  } finally {
    await srv.close();
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});
