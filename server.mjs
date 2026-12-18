import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createProjectStore } from './lib/storage.mjs';
import { createGeminiService } from './lib/gemini.mjs';
import { CORE_PROMPTS, ensurePrdMetaBlock, ensureTechMetaBlock, extractArchitectureDiagram } from './lib/templates.mjs';
import { exportProjectJson, exportProjectMarkdown, exportProjectZip } from './lib/export.mjs';
import {
  HttpError,
  VALID_DOC_TYPES,
  cleanString,
  createRateLimiter,
  isValidId,
  readJsonBody,
  safeSlug,
  validateDecisionInput,
  validateIdeaInput,
  validateProjectCreate,
  validateTaskInput,
} from './lib/validation.mjs';

const DEFAULT_ROOT = dirname(fileURLToPath(import.meta.url));
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.mdc': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8',
  '.toml': 'text/plain; charset=utf-8',
  '.cff': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const BLOCKED_SEGMENTS = new Set(['.git', 'node_modules', '.data']);

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, body, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': contentType, ...extraHeaders });
  res.end(body);
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'local';
}

const REPO_VIEWER_STYLES = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 2rem 1rem 4rem;
    background: #f8fafc;
    color: #0f172a;
    font: 1rem/1.55 system-ui, -apple-system, sans-serif;
  }
  main { max-width: 56rem; margin: auto; }
  h1 { margin: 0 0 0.25rem; font-size: 1.75rem; line-height: 1.2; }
  h2 { margin: 2rem 0 0.65rem; font-size: 1.1rem; border-bottom: 1px solid #e2e8f0; padding-bottom: 0.35rem; }
  p { margin: 0.5rem 0; }
  a { color: #0f766e; text-underline-offset: 2px; }
  a:hover { color: #115e59; }
  :focus-visible { outline: 3px solid #0f766e; outline-offset: 2px; }
  .lead { color: #475569; margin-top: 0.25rem; }
  .primary-action {
    display: inline-block;
    margin-top: 1rem;
    padding: 0.6rem 1rem;
    background: #0f766e;
    color: #ffffff;
    text-decoration: none;
    border-radius: 0.4rem;
    font-weight: 600;
  }
  .secondary-action {
    display: inline-block;
    margin-left: 0.5rem;
    padding: 0.55rem 0.9rem;
    border: 1px solid #cbd5e1;
    color: #0f172a;
    text-decoration: none;
    border-radius: 0.4rem;
    font-weight: 500;
    background: #ffffff;
    cursor: pointer;
    font: inherit;
  }
  ul.file-list { list-style: none; padding: 0; margin: 0; }
  ul.file-list li {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.5rem 1rem;
    padding: 0.55rem 0;
    border-bottom: 1px solid #e2e8f0;
  }
  ul.file-list li span.desc { color: #475569; font-size: 0.92rem; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9rem; }
  pre {
    margin: 0.75rem 0 0;
    padding: 1rem;
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 0.4rem;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
    font: 0.88rem/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; margin: 0.75rem 0 1rem; }
  footer { margin-top: 2.5rem; font-size: 0.88rem; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 1rem; }
`;

function renderRepoPage(title, bodyHtml) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)}</title>
    <style>${REPO_VIEWER_STYLES}</style>
  </head>
  <body>
    <main>${bodyHtml}</main>
  </body>
</html>`;
}

export function createAppServer({
  rootDir = DEFAULT_ROOT,
  dataDir = process.env.PRODUCT_FACTORY_DATA_DIR || join(rootDir, '.data'),
  aiRateLimitMax = 15,
} = {}) {
  const ROOT = resolve(rootDir);
  const PUBLIC_DIR = join(ROOT, 'public');
  const CLI_BIN = join(ROOT, 'cli', 'bin', 'vibeworkflow.js');
  const store = createProjectStore(dataDir);
  const gemini = createGeminiService(ROOT);
  const checkAiRateLimit = createRateLimiter({ windowMs: 60_000, max: aiRateLimitMax });

  function safeResolve(relPath) {
    if (!relPath || typeof relPath !== 'string') return null;
    if (relPath.includes('\0')) return null;
    const cleaned = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const full = resolve(ROOT, cleaned);
    if (full !== ROOT && !full.startsWith(ROOT + sep)) return null;
    const rel = relative(ROOT, full);
    if (!rel || rel.startsWith('..')) return null;
    const parts = rel.split(sep);
    if (
      parts.some(
        (p) =>
          BLOCKED_SEGMENTS.has(p) ||
          p === '.env' ||
          (p.startsWith('.env.') && p !== '.env.example'),
      )
    ) {
      return null;
    }
    return { full, rel: rel.replaceAll('\\', '/') };
  }

  function safeResolvePublic(urlPath) {
    const cleaned = urlPath.replace(/^\/+/, '');
    if (!cleaned || cleaned.includes('\0')) return null;
    const full = resolve(PUBLIC_DIR, cleaned);
    if (!full.startsWith(PUBLIC_DIR + sep)) return null;
    return full;
  }

  function collectFiles(dirRel, maxDepth = 4) {
    const start = safeResolve(dirRel);
    if (!start || !existsSync(start.full) || !statSync(start.full).isDirectory()) return [];
    const results = [];
    function walk(absDir, depth) {
      if (depth > maxDepth) return;
      const entries = readdirSync(absDir).sort((a, b) => a.localeCompare(b));
      for (const entry of entries) {
        if (BLOCKED_SEGMENTS.has(entry) || entry === 'dist' || entry === 'dist-test') continue;
        const abs = join(absDir, entry);
        const st = statSync(abs);
        if (st.isDirectory()) walk(abs, depth + 1);
        else results.push(relative(ROOT, abs).replaceAll('\\', '/'));
      }
    }
    walk(start.full, 0);
    return results;
  }

  function getCliInfo() {
    let version = null;
    try {
      const cliPkg = JSON.parse(readFileSync(join(ROOT, 'cli', 'package.json'), 'utf8'));
      version = cliPkg.version || null;
    } catch {
      version = null;
    }
    const built = existsSync(join(ROOT, 'cli', 'dist', 'cli.js'));
    return { available: built, version };
  }

  function getCliHelp() {
    try {
      if (!existsSync(join(ROOT, 'cli', 'dist', 'cli.js'))) {
        return 'CLI is not built yet. Run "npm run build" to compile cli/dist/cli.js.';
      }
      return execFileSync(process.execPath, [CLI_BIN, '--help'], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 5000,
      }).trim();
    } catch (err) {
      return `Unable to read vibeworkflow --help: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  function renderListItems(files) {
    return files
      .map(
        (rel) =>
          `<li><a class="mono" href="/view?file=${encodeURIComponent(rel)}">${escapeHtml(rel)}</a><a href="/raw/${rel.split('/').map(encodeURIComponent).join('/')}">Raw</a></li>`,
      )
      .join('\n');
  }

  function renderRepoIndex() {
    const docsFiles = collectFiles('docs');
    const firstExampleFiles = collectFiles('examples/first-project');
    const redditExampleFiles = collectFiles('examples/reddit-to-ai');
    const templateFiles = collectFiles('templates', 2);
    const cliHelp = getCliHelp();
    const promptItems = CORE_PROMPTS.filter((p) => existsSync(join(ROOT, p.file)))
      .map(
        (p) =>
          `<li><div><a class="mono" href="/view?file=${encodeURIComponent(p.file)}">${escapeHtml(p.file)}</a><br><span class="desc">${escapeHtml(p.title)}</span></div><a href="/raw/${encodeURIComponent(p.file)}">Raw</a></li>`,
      )
      .join('\n');

    return renderRepoPage(
      'Repository Browser — Vibe Workflow',
      `
        <header>
          <p><a href="/">&larr; Open AI Product Factory</a></p>
          <h1>Repository Templates &amp; Docs</h1>
          <p class="lead">Original <span class="mono">vibe-coding-prompt-template</span> prompts, worked examples, documentation, and the <span class="mono">vibeworkflow</span> CLI.</p>
          <p>
            <a class="primary-action" href="/examples/first-project/">Open Reading List Example</a>
            <a class="secondary-action" href="/view?file=README.md">Read README</a>
          </p>
        </header>
        <section><h2>Core Prompts</h2><ul class="file-list">${promptItems}</ul></section>
        <section><h2>Worked Examples</h2><ul class="file-list">${renderListItems([...firstExampleFiles, ...redditExampleFiles])}</ul></section>
        <section><h2>vibeworkflow CLI</h2><pre>${escapeHtml(cliHelp)}</pre></section>
        <section><h2>Documentation</h2><ul class="file-list">${renderListItems(docsFiles)}</ul></section>
        <section><h2>Templates</h2><ul class="file-list">${renderListItems(templateFiles)}</ul></section>
        <footer>AI Product Factory · Preserving all original repository files and workflows.</footer>
      `,
    );
  }

  function renderFileViewer(relPath) {
    const target = safeResolve(relPath);
    if (!target || !existsSync(target.full) || !statSync(target.full).isFile()) return null;
    if (extname(target.full).toLowerCase() === '.html') {
      return { redirect: '/' + target.rel };
    }
    const content = readFileSync(target.full, 'utf8');
    const rawHref = '/raw/' + target.rel.split('/').map(encodeURIComponent).join('/');
    return {
      html: renderRepoPage(
        `${target.rel} — Vibe Workflow`,
        `
          <header>
            <p><a href="/">&larr; AI Product Factory</a> · <a href="/repo">Repository index</a></p>
            <h1 class="mono" style="font-size: 1.25rem; word-break: break-all;">${escapeHtml(target.rel)}</h1>
            <div class="toolbar">
              <button type="button" class="secondary-action" style="margin-left: 0;" id="copy-btn">Copy contents</button>
              <a href="${rawHref}">Open raw file</a>
              <span id="copy-status" role="status" class="desc"></span>
            </div>
          </header>
          <pre id="file-content">${escapeHtml(content)}</pre>
          <script>
            const btn = document.querySelector('#copy-btn');
            const status = document.querySelector('#copy-status');
            const content = document.querySelector('#file-content').textContent;
            btn.addEventListener('click', async () => {
              try {
                await navigator.clipboard.writeText(content);
                status.textContent = 'Copied.';
              } catch {
                status.textContent = 'Copy unavailable — select the text above.';
              }
            });
          </script>
        `,
      ),
    };
  }

  function sendSse(res, eventName, data) {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  async function handleGenerate(req, res, projectId, stage) {
    const rate = checkAiRateLimit(getClientIp(req));
    if (!rate.allowed) {
      sendJson(
        res,
        429,
        { error: 'Too many AI generation requests. Please wait a moment and try again.' },
        { 'Retry-After': String(rate.retryAfterSec) },
      );
      return;
    }

    const body = await readJsonBody(req);
    const project = store.getProject(projectId);
    const section = cleanString(body.section, 160);
    const instructions = cleanString(body.instructions, 2000);
    const wantsStream = body.stream === true && stage !== 'tasks';

    if (stage === 'brief' && !project.idea?.rawIdea?.trim()) {
      throw new HttpError(400, 'Please describe your product idea in Idea Lab before generating a Product Brief.');
    }

    if (stage === 'tasks') {
      const tasks = await gemini.generateTasks(project, { instructions });
      const updated = store.replaceTasks(projectId, tasks, 'ai');
      sendJson(res, 200, { project: updated, tasks: updated.tasks });
      return;
    }

    if (!['brief', 'research', 'prd', 'architecture'].includes(stage)) {
      throw new HttpError(404, 'Unknown generation stage.');
    }

    // Fail fast with proper JSON status code before switching to SSE headers
    const cfg = gemini.getConfig();
    if (!cfg.configured) {
      throw new HttpError(
        503,
        'Gemini API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets or your server environment to enable AI generation.',
      );
    }

    if (wantsStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      sendSse(res, 'start', { stage, model: cfg.model });

      try {
        const onDelta = (delta) => sendSse(res, 'delta', { text: delta });
        let updated;
        if (stage === 'brief') {
          const out = await gemini.generateBrief(project, { section, instructions, onDelta });
          updated = store.saveDocument(projectId, 'brief', {
            content: out.content,
            source: 'ai',
            label: section ? `Regenerated "${section}"` : 'Generated with Gemini',
          });
        } else if (stage === 'research') {
          const useSearch = body.useSearch !== false;
          const out = await gemini.generateResearch(project, { section, instructions, useSearch, onDelta });
          updated = store.saveDocument(projectId, 'research', {
            content: out.content,
            source: 'ai',
            label: section ? `Regenerated "${section}"` : 'Generated with Gemini',
            extra: { grounded: out.grounded, sources: out.sources, generatedAt: out.generatedAt },
          });
        } else if (stage === 'prd') {
          const out = await gemini.generatePrd(project, { section, instructions, onDelta });
          updated = store.saveDocument(projectId, 'prd', {
            content: out.content,
            source: 'ai',
            label: section ? `Regenerated "${section}"` : 'Generated with Gemini',
            extra: { meta: out.meta },
          });
        } else if (stage === 'architecture') {
          const out = await gemini.generateArchitecture(project, { section, instructions, onDelta });
          updated = store.saveDocument(projectId, 'architecture', {
            content: out.content,
            source: 'ai',
            label: section ? `Regenerated "${section}"` : 'Generated with Gemini',
            extra: { meta: out.meta, diagram: out.diagram },
          });
        }
        sendSse(res, 'done', { project: updated, stage });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        const message = err instanceof HttpError ? err.message : 'Unexpected server error during generation.';
        sendSse(res, 'error', { status, error: message });
      } finally {
        res.end();
      }
      return;
    }

    let updated;
    if (stage === 'brief') {
      const out = await gemini.generateBrief(project, { section, instructions });
      updated = store.saveDocument(projectId, 'brief', {
        content: out.content,
        source: 'ai',
        label: section ? `Regenerated "${section}"` : 'Generated with Gemini',
      });
    } else if (stage === 'research') {
      const useSearch = body.useSearch !== false;
      const out = await gemini.generateResearch(project, { section, instructions, useSearch });
      updated = store.saveDocument(projectId, 'research', {
        content: out.content,
        source: 'ai',
        label: section ? `Regenerated "${section}"` : 'Generated with Gemini',
        extra: { grounded: out.grounded, sources: out.sources, generatedAt: out.generatedAt },
      });
    } else if (stage === 'prd') {
      const out = await gemini.generatePrd(project, { section, instructions });
      updated = store.saveDocument(projectId, 'prd', {
        content: out.content,
        source: 'ai',
        label: section ? `Regenerated "${section}"` : 'Generated with Gemini',
        extra: { meta: out.meta },
      });
    } else if (stage === 'architecture') {
      const out = await gemini.generateArchitecture(project, { section, instructions });
      updated = store.saveDocument(projectId, 'architecture', {
        content: out.content,
        source: 'ai',
        label: section ? `Regenerated "${section}"` : 'Generated with Gemini',
        extra: { meta: out.meta, diagram: out.diagram },
      });
    }
    sendJson(res, 200, { project: updated });
  }

  async function handleApi(req, res, url, pathname) {
    const method = req.method || 'GET';

    // Status & CLI info
    if (pathname === '/api/status' && method === 'GET') {
      const ai = gemini.getConfig();
      const cli = getCliInfo();
      sendJson(res, 200, {
        aiConfigured: ai.configured,
        model: ai.model,
        cliAvailable: cli.available,
        cliVersion: cli.version,
      });
      return true;
    }

    if (pathname === '/api/cli-help' && method === 'GET') {
      sendText(res, 200, getCliHelp() + '\n');
      return true;
    }

    if (pathname === '/api/repo/templates' && method === 'GET') {
      const prompts = CORE_PROMPTS.filter((p) => existsSync(join(ROOT, p.file)));
      sendJson(res, 200, {
        prompts,
        docs: collectFiles('docs'),
        examples: [...collectFiles('examples/first-project'), ...collectFiles('examples/reddit-to-ai')],
        templates: collectFiles('templates', 2),
        skills: collectFiles('workflow/skills', 2),
        cliHelp: getCliHelp(),
      });
      return true;
    }

    // Projects collection
    if (pathname === '/api/projects' && method === 'GET') {
      const all = store.listProjects();
      const summaries = all.map(store.summarizeProject);
      const recentDocuments = store.getRecentDocuments(all, 10);
      const totalTasks = all.reduce((n, p) => n + p.progress.taskCounts.total, 0);
      const completedTasks = all.reduce((n, p) => n + p.progress.taskCounts.completed, 0);
      const completedDocs = all.reduce((n, p) => {
        return (
          n +
          (p.documents.brief.content.trim() ? 1 : 0) +
          (p.documents.research.content.trim() ? 1 : 0) +
          (p.documents.prd.content.trim() ? 1 : 0) +
          (p.documents.architecture.content.trim() ? 1 : 0)
        );
      }, 0);
      sendJson(res, 200, {
        projects: summaries,
        recentDocuments,
        stats: {
          projectCount: all.length,
          completedDocs,
          totalTasks,
          completedTasks,
        },
      });
      return true;
    }

    if (pathname === '/api/projects' && method === 'POST') {
      const body = await readJsonBody(req);
      const input = validateProjectCreate(body);
      const project = store.createProject(input);
      sendJson(res, 201, { project });
      return true;
    }

    // Project sub-routes: /api/projects/:id/...
    const match = /^\/api\/projects\/([^/]+)(?:\/(.*))?$/.exec(pathname);
    if (!match) {
      if (pathname.startsWith('/api/')) {
        throw new HttpError(404, 'API route not found.');
      }
      return false;
    }

    const projectId = match[1];
    if (!isValidId(projectId)) {
      throw new HttpError(400, 'Invalid project ID.');
    }
    const sub = match[2] || '';

    // Single project CRUD
    if (!sub) {
      if (method === 'GET') {
        sendJson(res, 200, { project: store.getProject(projectId) });
        return true;
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const patch = {};
        if (body.name !== undefined) {
          const name = cleanString(body.name, 120);
          if (!name) throw new HttpError(400, 'Project name cannot be empty.');
          patch.name = name;
        }
        if (body.idea !== undefined) {
          patch.idea = validateIdeaInput(body.idea, { requireIdea: false });
        }
        if (body.notes !== undefined) {
          patch.notes = cleanString(body.notes, 20000);
        }
        if (body.status !== undefined) {
          patch.status = cleanString(body.status, 30);
        }
        const project = store.updateProject(projectId, patch);
        sendJson(res, 200, { project });
        return true;
      }
      if (method === 'DELETE') {
        const result = store.deleteProject(projectId);
        sendJson(res, 200, result);
        return true;
      }
      throw new HttpError(405, 'Method not allowed.');
    }

    // Export
    if (sub === 'export' && method === 'GET') {
      const project = store.getProject(projectId);
      const format = (url.searchParams.get('format') || 'markdown').toLowerCase();
      const slug = safeSlug(project.name);
      if (format === 'json') {
        sendText(res, 200, exportProjectJson(project), 'application/json; charset=utf-8', {
          'Content-Disposition': `attachment; filename="${slug}-project.json"`,
          'Cache-Control': 'no-store',
        });
        return true;
      }
      if (format === 'zip') {
        const buf = exportProjectZip(project);
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': buf.length,
          'Content-Disposition': `attachment; filename="${slug}-vibeworkflow.zip"`,
          'Cache-Control': 'no-store',
        });
        res.end(buf);
        return true;
      }
      sendText(res, 200, exportProjectMarkdown(project), 'text/markdown; charset=utf-8', {
        'Content-Disposition': `attachment; filename="${slug}-export.md"`,
        'Cache-Control': 'no-store',
      });
      return true;
    }

    // Generation: POST /api/projects/:id/generate/:stage
    const genMatch = /^generate\/([a-z]+)$/.exec(sub);
    if (genMatch && method === 'POST') {
      await handleGenerate(req, res, projectId, genMatch[1]);
      return true;
    }

    // Document save / restore
    const docRestoreMatch = /^documents\/([a-z]+)\/restore$/.exec(sub);
    if (docRestoreMatch && method === 'POST') {
      const docType = docRestoreMatch[1];
      const body = await readJsonBody(req);
      const version = Number(body.version);
      if (!Number.isInteger(version) || version < 1) {
        throw new HttpError(400, 'A valid version number is required.');
      }
      const project = store.restoreDocumentVersion(projectId, docType, version);
      sendJson(res, 200, { project });
      return true;
    }

    const docMatch = /^documents\/([a-z]+)$/.exec(sub);
    if (docMatch && method === 'PUT') {
      const docType = docMatch[1];
      if (!VALID_DOC_TYPES.has(docType)) {
        throw new HttpError(400, 'Invalid document type.');
      }
      const body = await readJsonBody(req);
      const content = typeof body.content === 'string' ? body.content.slice(0, 200_000) : null;
      if (content === null) {
        throw new HttpError(400, 'Document content must be a string.');
      }
      const existing = store.getProject(projectId);
      const extra = {};
      if (docType === 'prd') {
        const parsed = ensurePrdMetaBlock(content, existing);
        extra.meta = parsed.meta;
      } else if (docType === 'architecture') {
        const parsed = ensureTechMetaBlock(content, existing);
        extra.meta = parsed.meta;
        extra.diagram = extractArchitectureDiagram(content);
      }
      const label = cleanString(body.label, 120) || 'Manual edit';
      const project = store.saveDocument(projectId, docType, {
        content,
        source: 'user',
        label,
        extra,
      });
      sendJson(res, 200, { project });
      return true;
    }

    // Tasks
    if (sub === 'tasks' && method === 'POST') {
      const body = await readJsonBody(req);
      const taskInput = validateTaskInput(body, { partial: false });
      const result = store.addTask(projectId, taskInput);
      sendJson(res, 201, result);
      return true;
    }

    const taskMatch = /^tasks\/([^/]+)$/.exec(sub);
    if (taskMatch) {
      const taskId = taskMatch[1];
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const patch = validateTaskInput(body, { partial: true });
        const result = store.updateTask(projectId, taskId, patch);
        sendJson(res, 200, result);
        return true;
      }
      if (method === 'DELETE') {
        const project = store.deleteTask(projectId, taskId);
        sendJson(res, 200, { project });
        return true;
      }
      throw new HttpError(405, 'Method not allowed.');
    }

    // Decisions (Project Memory)
    if (sub === 'decisions' && method === 'POST') {
      const body = await readJsonBody(req);
      const decisionInput = validateDecisionInput(body);
      const result = store.addDecision(projectId, decisionInput);
      sendJson(res, 201, result);
      return true;
    }

    const decisionMatch = /^decisions\/([^/]+)$/.exec(sub);
    if (decisionMatch && method === 'DELETE') {
      const project = store.deleteDecision(projectId, decisionMatch[1]);
      sendJson(res, 200, { project });
      return true;
    }

    throw new HttpError(404, 'API route not found.');
  }

  const server = createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      let pathname;
      try {
        pathname = decodeURIComponent(reqUrl.pathname);
      } catch {
        sendText(res, 400, 'Malformed URL.');
        return;
      }

      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, reqUrl, pathname);
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        const appIndex = join(PUBLIC_DIR, 'index.html');
        if (existsSync(appIndex)) {
          sendText(res, 200, readFileSync(appIndex), 'text/html; charset=utf-8');
          return;
        }
        sendText(res, 200, renderRepoIndex(), 'text/html; charset=utf-8');
        return;
      }

      if (pathname === '/repo' || pathname === '/repo/') {
        sendText(res, 200, renderRepoIndex(), 'text/html; charset=utf-8');
        return;
      }

      if (pathname === '/view') {
        const file = reqUrl.searchParams.get('file') || '';
        const result = renderFileViewer(file);
        if (!result) {
          sendText(res, 404, 'File not found.');
          return;
        }
        if (result.redirect) {
          res.writeHead(302, { Location: result.redirect });
          res.end();
          return;
        }
        sendText(res, 200, result.html, 'text/html; charset=utf-8');
        return;
      }

      if (pathname.startsWith('/raw/')) {
        const target = safeResolve(pathname.slice('/raw/'.length));
        if (!target || !existsSync(target.full) || !statSync(target.full).isFile()) {
          sendText(res, 404, 'File not found.');
          return;
        }
        const ext = extname(target.full).toLowerCase();
        sendText(res, 200, readFileSync(target.full), MIME_TYPES[ext] || 'text/plain; charset=utf-8');
        return;
      }

      if (pathname === '/examples/first-project' || pathname === '/examples/first-project/') {
        const examplePath = join(ROOT, 'examples', 'first-project', 'index.html');
        if (existsSync(examplePath)) {
          sendText(res, 200, readFileSync(examplePath), 'text/html; charset=utf-8');
          return;
        }
      }

      // Serve frontend static assets from public/ first
      const publicTarget = safeResolvePublic(pathname);
      if (publicTarget && existsSync(publicTarget) && statSync(publicTarget).isFile()) {
        const ext = extname(publicTarget).toLowerCase();
        sendText(res, 200, readFileSync(publicTarget), MIME_TYPES[ext] || 'application/octet-stream');
        return;
      }

      // Fallback to existing safe repo static assets (e.g. examples/first-project/...)
      const staticTarget = safeResolve(pathname.slice(1));
      if (staticTarget && existsSync(staticTarget.full) && statSync(staticTarget.full).isFile()) {
        const ext = extname(staticTarget.full).toLowerCase();
        sendText(res, 200, readFileSync(staticTarget.full), MIME_TYPES[ext] || 'application/octet-stream');
        return;
      }

      sendText(res, 404, 'Not found.');
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof HttpError ? err.message : 'Unexpected server error.';
      if (req.url?.startsWith('/api/')) {
        if (!res.headersSent) {
          sendJson(res, status, { error: message });
        } else {
          res.end();
        }
        return;
      }
      if (!res.headersSent) {
        sendText(res, status, message);
      }
    }
  });

  return { server, store, gemini };
}

// Start server when executed directly (not when imported by tests)
const isDirectRun = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  const PORT = Number(process.env.PORT || 3000);
  const HOST = '0.0.0.0';
  const { server } = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`AI Product Factory server listening on http://${HOST}:${PORT}`);
  });
}
