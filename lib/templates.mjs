import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CORE_PROMPTS = [
  {
    id: 'research',
    file: 'part1-deepresearch.md',
    stage: 'Step 1 · Research',
    title: 'Deep Research Prompt Builder',
    summary: 'Turns a rough idea into a structured research request and grounds assumptions before scoping.',
  },
  {
    id: 'prd',
    file: 'part2-prd-mvp.md',
    stage: 'Step 2 · PRD',
    title: 'PRD Generator',
    summary: 'Defines target personas, user stories, MVP scope, out-of-scope items, metrics, and Handoff Context.',
  },
  {
    id: 'techdesign',
    file: 'part3-tech-design-mvp.md',
    stage: 'Step 3 · Architecture',
    title: 'Technical Design Generator',
    summary: 'Selects stack, architecture, schema, security, deployment plan, and trade-offs matched to requirements.',
  },
  {
    id: 'agent',
    file: 'part4-notes-for-agent.md',
    stage: 'Step 4 · Agent Setup',
    title: 'Coding Assistant Instructions',
    summary: 'Produces AGENTS.md, MEMORY.md, REVIEW-CHECKLIST.md, and agent_docs/ compatible with vibeworkflow.',
  },
];

const cache = new Map();

function readSafe(root, relFile) {
  if (cache.has(relFile)) return cache.get(relFile);
  const full = join(root, relFile);
  if (!existsSync(full)) return '';
  const content = readFileSync(full, 'utf8');
  cache.set(relFile, content);
  return content;
}

/**
 * Extract structured guidance excerpts from the repository's real prompt templates
 * so AI generation inherits the repo's exact methodology without blowing the prompt budget.
 */
export function getTemplateMethodology(root, id) {
  const map = {
    research: 'part1-deepresearch.md',
    prd: 'part2-prd-mvp.md',
    techdesign: 'part3-tech-design-mvp.md',
    agent: 'part4-notes-for-agent.md',
  };
  const file = map[id];
  if (!file) return '';
  const raw = readSafe(root, file);
  if (!raw) return '';

  // Keep section headings + key grounding/contract rules from the authentic template
  const lines = raw.split('\n');
  const distilled = [];
  let inContract = false;
  for (const line of lines) {
    if (line.includes('Freshness & Grounding') || line.includes('Handoff Context') || line.includes('schemaVersion')) {
      inContract = true;
    }
    if (
      line.startsWith('#') ||
      line.includes('Unverified') ||
      line.includes('Out of Scope') ||
      line.includes('Definition of Done') ||
      inContract
    ) {
      distilled.push(line);
      if (inContract && distilled.length > 0 && line.trim() === '```' && distilled.slice(-6).some((l) => l.includes('schemaVersion'))) {
        inContract = false;
      }
    }
    if (distilled.join('\n').length > 3500) break;
  }
  return distilled.join('\n');
}

export function getDocumentContractExcerpt(root) {
  return readSafe(root, 'docs/workflow/document-contract.md').slice(0, 2600);
}

export function extractFencedJsonMeta(markdown, expectedType) {
  if (typeof markdown !== 'string') return null;
  const re = /```json\s*([\s\S]*?)```/gi;
  let match;
  let candidate = null;
  while ((match = re.exec(markdown)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (parsed && typeof parsed === 'object' && parsed.documentType === expectedType) {
        candidate = parsed;
      }
    } catch {
      // ignore unrelated or malformed JSON blocks
    }
  }
  return candidate;
}

export function ensurePrdMetaBlock(markdown, project) {
  const existing = extractFencedJsonMeta(markdown, 'prd');
  if (existing && existing.schemaVersion === 1 && existing.appName && existing.oneLiner && existing.targetUsers) {
    return { content: markdown, meta: existing };
  }
  const meta = {
    schemaVersion: 1,
    documentType: 'prd',
    appName: project.name,
    oneLiner: (project.idea?.rawIdea || project.name).slice(0, 140),
    targetUsers: project.idea?.targetAudience || 'Early adopters validating the MVP',
    mustHave: ['Core workflow from Idea Lab', 'Persistent data handling', 'Clear error and empty states'],
  };
  const appended = `${markdown.trim()}\n\n## Project Metadata (vibeworkflow contract)\n\n\`\`\`json\n${JSON.stringify(meta, null, 2)}\n\`\`\`\n`;
  return { content: appended, meta };
}

export function ensureTechMetaBlock(markdown, project) {
  const existing = extractFencedJsonMeta(markdown, 'techdesign');
  if (
    existing &&
    existing.schemaVersion === 1 &&
    existing.appName &&
    existing.stack &&
    typeof existing.stack === 'object' &&
    Object.values(existing.stack).some((v) => typeof v === 'string' && v.trim()) &&
    existing.commands &&
    typeof existing.commands === 'object' &&
    Object.values(existing.commands).some((v) => typeof v === 'string' && v.trim())
  ) {
    return { content: markdown, meta: existing };
  }
  const meta = {
    schemaVersion: 1,
    documentType: 'techdesign',
    appName: project.name,
    stack: {
      frontend: project.idea?.platform === 'Mobile' ? 'React Native or responsive web PWA (to confirm)' : 'Responsive web frontend (to confirm)',
      backend: 'Node.js HTTP API (to confirm)',
    },
    commands: {
      dev: 'npm run dev',
      build: 'npm run build',
      test: 'npm test',
    },
  };
  const appended = `${markdown.trim()}\n\n## Project Metadata (vibeworkflow contract)\n\n\`\`\`json\n${JSON.stringify(meta, null, 2)}\n\`\`\`\n`;
  return { content: appended, meta };
}

export function extractArchitectureDiagram(markdown) {
  if (typeof markdown !== 'string') return '';
  const mermaidMatch = /```mermaid\s*([\s\S]*?)```/i.exec(markdown);
  if (mermaidMatch) return mermaidMatch[1].trim();
  const asciiMatch = /```(?:text|ascii|diagram)?\s*([\s\S]*?(?:-->|->|──|┌|│|└)[\s\S]*?)```/i.exec(markdown);
  if (asciiMatch) return asciiMatch[1].trim();
  return '';
}
