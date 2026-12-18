import { safeSlug } from './validation.mjs';
import { ensurePrdMetaBlock, ensureTechMetaBlock } from './templates.mjs';

function buildRoadmapMarkdown(project) {
  const tasks = Array.isArray(project.tasks) ? project.tasks : [];
  if (tasks.length === 0) {
    return `# Development Roadmap: ${project.name}\n\nNo tasks have been generated or added yet.\n`;
  }
  const byPhase = new Map();
  for (const t of tasks) {
    const phase = t.phase || 'Other';
    if (!byPhase.has(phase)) byPhase.set(phase, []);
    byPhase.get(phase).push(t);
  }
  const lines = [
    `# Development Roadmap: ${project.name}`,
    '',
    `Progress: ${project.progress?.taskCounts?.completed || 0} of ${tasks.length} tasks completed.`,
    '',
  ];
  for (const [phase, phaseTasks] of byPhase.entries()) {
    lines.push(`## ${phase}`, '');
    for (const t of phaseTasks) {
      const box = t.status === 'Completed' ? 'x' : ' ';
      lines.push(`- [${box}] **${t.title}** (${t.priority} · ${t.complexity} · ${t.status})`);
      if (t.description) lines.push(`  - ${t.description}`);
      if (t.dependencies?.length) lines.push(`  - Dependencies: ${t.dependencies.join(', ')}`);
      if (t.acceptanceCriteria?.length) {
        lines.push(`  - Acceptance criteria:`);
        for (const ac of t.acceptanceCriteria) lines.push(`    - ${ac}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

function buildAgentsMarkdown(project, prdPath, techPath) {
  return `# AGENTS.md — ${project.name}

This file holds durable project rules and links for AI coding assistants.

## Source Documents
- PRD: \`${prdPath}\`
- Technical Architecture: \`${techPath}\`
- Product Brief: \`docs/PRODUCT_BRIEF.md\`
- Research Notes: \`docs/research-${safeSlug(project.name)}.md\`
- Roadmap: \`docs/ROADMAP.md\`

## Project Summary
- **Platform:** ${project.idea?.platform || 'Web'}
- **Experience Level:** ${project.idea?.experience || 'In Between'}
- **Idea:** ${project.idea?.rawIdea || 'Not yet captured.'}

## Working Rules
- Inspect existing code before making changes.
- Follow the agreed MVP scope in \`${prdPath}\` and architecture decisions in \`${techPath}\`.
- Update \`MEMORY.md\` after completing a slice so the next session has accurate context.
- Verify setup with \`npx vibeworkflow doctor\`. Note that \`doctor\` checks setup only; build and behavior remain Not checked until run.
`;
}

function buildMemoryMarkdown(project) {
  const decisionLines = project.decisions?.length
    ? project.decisions.map((d) => `- **${d.title}:** ${d.decision}${d.rationale ? ` (${d.rationale})` : ''}`).join('\n')
    : '- No decisions recorded yet.';
  return `# MEMORY.md — ${project.name}

Last updated: ${project.updatedAt}
Status: ${project.status}

## Current Progress
- Completed planning stages: ${project.progress?.completedStages || 0}/${project.progress?.totalStages || 6}
- Tasks: ${project.progress?.taskCounts?.completed || 0} completed, ${project.progress?.taskCounts?.inProgress || 0} in progress, ${project.progress?.taskCounts?.blocked || 0} blocked, ${project.progress?.taskCounts?.notStarted || 0} not started

## Recorded Decisions
${decisionLines}

## Project Notes
${project.notes?.trim() || 'No notes recorded yet.'}
`;
}

/**
 * Returns a map of relative file paths -> UTF-8 content organized for AI coding tools
 * and compatible with `npx vibeworkflow` (`vibe.project.json`, `docs/PRD-*-MVP.md`, `docs/TechDesign-*-MVP.md`).
 */
export function buildProjectFiles(project) {
  const slug = safeSlug(project.name);
  const prdRel = `docs/PRD-${slug}-MVP.md`;
  const techRel = `docs/TechDesign-${slug}-MVP.md`;
  const researchRel = `docs/research-${slug}.md`;
  const briefRel = `docs/PRODUCT_BRIEF.md`;

  const files = {};
  files['vibe.project.json'] = JSON.stringify(
    {
      schemaVersion: 1,
      templateVersion: '0.4.0',
      mode: 'guided',
      tools: ['local'],
      documents: {
        prd: prdRel,
        techdesign: techRel,
      },
    },
    null,
    2,
  ) + '\n';

  files[briefRel] = project.documents?.brief?.content?.trim()
    ? `${project.documents.brief.content.trim()}\n`
    : `# Product Brief: ${project.name}\n\nNot generated yet.\n`;

  const researchSources = project.documents?.research?.sources?.length
    ? `\n\n## Cited Sources\n\n${project.documents.research.sources.map((s) => `- [${s.title || s.url}](${s.url})`).join('\n')}\n`
    : '';
  files[researchRel] = project.documents?.research?.content?.trim()
    ? `${project.documents.research.content.trim()}${researchSources}\n`
    : `# Research Notes: ${project.name}\n\nNot generated yet.\n`;

  const prdContent = project.documents?.prd?.content?.trim()
    ? ensurePrdMetaBlock(project.documents.prd.content, project).content
    : ensurePrdMetaBlock(`# Product Requirements Document: ${project.name} MVP\n\nNot generated yet.\n`, project).content;
  files[prdRel] = prdContent;

  const techContent = project.documents?.architecture?.content?.trim()
    ? ensureTechMetaBlock(project.documents.architecture.content, project).content
    : ensureTechMetaBlock(`# Technical Design Document: ${project.name} MVP\n\nNot generated yet.\n`, project).content;
  files[techRel] = techContent;

  files['docs/ROADMAP.md'] = buildRoadmapMarkdown(project);
  files['AGENTS.md'] = buildAgentsMarkdown(project, prdRel, techRel);
  files['MEMORY.md'] = buildMemoryMarkdown(project);

  return files;
}

export function exportProjectJson(project) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      format: 'ai-product-factory-project-v1',
      project,
    },
    null,
    2,
  );
}

export function exportProjectMarkdown(project) {
  const files = buildProjectFiles(project);
  const sections = Object.entries(files).map(
    ([rel, content]) => `\n<!-- FILE: ${rel} -->\n\n${content.trim()}\n`,
  );
  return `# ${project.name} — Project Export\n\nExported at: ${new Date().toISOString()}\n${sections.join('\n---\n')}\n`;
}

// Pure-JS CRC32 table so ZIP export works on every Node >= 18 with zero dependencies
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Create a standard uncompressed (STORE) ZIP archive buffer in pure Node.js.
 * Zero external dependencies and universally readable by macOS/Windows/Linux unzip tools.
 */
export function buildZipBuffer(fileMap) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const entries = Object.entries(fileMap);

  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const crc = crc32(dataBuf);

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(0, 8); // compression: STORE
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18); // compressed size
    localHeader.writeUInt32LE(dataBuf.length, 22); // uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len
    nameBuf.copy(localHeader, 30);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central dir signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(0, 10); // STORE
    centralHeader.writeUInt16LE(0, 12); // mod time
    centralHeader.writeUInt16LE(0, 14); // mod date
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset
    nameBuf.copy(centralHeader, 46);

    localParts.push(localHeader, dataBuf);
    centralParts.push(centralHeader);
    offset += localHeader.length + dataBuf.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralSize, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, endRecord]);
}

export function exportProjectZip(project) {
  const slug = safeSlug(project.name);
  const files = buildProjectFiles(project);
  const wrapped = {};
  for (const [rel, content] of Object.entries(files)) {
    wrapped[`${slug}/${rel}`] = content;
  }
  return buildZipBuffer(wrapped);
}
