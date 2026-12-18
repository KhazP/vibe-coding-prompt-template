import { GoogleGenAI } from '@google/genai';
import {
  ensurePrdMetaBlock,
  ensureTechMetaBlock,
  extractArchitectureDiagram,
  getDocumentContractExcerpt,
  getTemplateMethodology,
} from './templates.mjs';
import { HttpError, isSafeHttpUrl } from './validation.mjs';

const DEFAULT_MODEL = 'gemini-4-hydrogen';
const REQUEST_TIMEOUT_MS = 65_000;

export function getGeminiConfig() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const model = (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  return {
    configured: Boolean(apiKey),
    model,
  };
}

let cachedClient = null;
let cachedKey = null;

function getClient() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new HttpError(
      503,
      'Gemini API key is not configured on the server. Set GEMINI_API_KEY in the server environment and try again.',
    );
  }
  if (!cachedClient || cachedKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedKey = apiKey;
  }
  return cachedClient;
}

function classifyGeminiError(err) {
  if (err instanceof HttpError) return err;
  const rawMessage = err instanceof Error ? err.message : String(err);
  const status = err?.status || err?.statusCode || 0;

  if (/abort|timeout/i.test(rawMessage)) {
    return new HttpError(504, 'Gemini request timed out. Please try again with a shorter request or retry in a moment.');
  }
  if (status === 401 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED|unauthorized/i.test(rawMessage)) {
    return new HttpError(403, 'Gemini API key was rejected. Check GEMINI_API_KEY in Settings > Secrets.');
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|rate limit|quota/i.test(rawMessage)) {
    return new HttpError(429, 'Gemini API rate limit or quota was reached. Please wait briefly and try again.');
  }
  if (status === 404 || /NOT_FOUND/i.test(rawMessage)) {
    return new HttpError(404, `Configured Gemini model "${getGeminiConfig().model}" was not found. Check GEMINI_MODEL.`);
  }
  return new HttpError(502, `Gemini generation failed: ${rawMessage.slice(0, 220)}`);
}

async function withTimeoutAndRetry(fn, { timeoutMs = REQUEST_TIMEOUT_MS, retries = 1 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let timer;
    try {
      const result = await Promise.race([
        fn(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new HttpError(504, 'Gemini request timed out.')), timeoutMs);
        }),
      ]);
      clearTimeout(timer);
      return result;
    } catch (err) {
      clearTimeout(timer);
      lastError = classifyGeminiError(err);
      const retryable = lastError.status === 429 || lastError.status === 502 || lastError.status === 503;
      if (attempt < retries && retryable) {
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
        continue;
      }
      throw lastError;
    }
  }
  throw lastError;
}

function buildProjectContext(project, { includeBrief = true, includeResearch = true, includePrd = true, includeArch = false } = {}) {
  const parts = [];
  parts.push(`Project Name: ${project.name}`);
  parts.push(`Platform Preference: ${project.idea?.platform || 'Web'}`);
  parts.push(`Technical Experience Level: ${project.idea?.experience || 'In Between'}`);
  if (project.idea?.industry) parts.push(`Industry: ${project.idea.industry}`);
  if (project.idea?.budget) parts.push(`Budget Range: ${project.idea.budget}`);
  if (project.idea?.targetAudience) parts.push(`Target Audience: ${project.idea.targetAudience}`);
  if (project.idea?.problem) parts.push(`Problem Statement: ${project.idea.problem}`);
  if (project.idea?.requirements) parts.push(`Additional Requirements: ${project.idea.requirements}`);
  parts.push(`\nOriginal Idea:\n${project.idea?.rawIdea || '(not specified yet)'}`);

  if (project.notes?.trim()) {
    parts.push(`\nProject Memory Notes & Preferences:\n${project.notes.slice(0, 2500)}`);
  }

  if (Array.isArray(project.decisions) && project.decisions.length > 0) {
    const decisionLines = project.decisions
      .slice(0, 12)
      .map((d) => `- ${d.title}: ${d.decision}${d.rationale ? ` (Rationale: ${d.rationale})` : ''}`);
    parts.push(`\nKey Decisions Already Made:\n${decisionLines.join('\n')}`);
  }

  if (includeBrief && project.documents?.brief?.content?.trim()) {
    parts.push(`\nSaved Product Brief (v${project.documents.brief.version || 1}):\n${project.documents.brief.content.slice(0, 6000)}`);
  }
  if (includeResearch && project.documents?.research?.content?.trim()) {
    parts.push(`\nSaved Research Notes (v${project.documents.research.version || 1}):\n${project.documents.research.content.slice(0, 6000)}`);
  }
  if (includePrd && project.documents?.prd?.content?.trim()) {
    parts.push(`\nSaved PRD (v${project.documents.prd.version || 1}):\n${project.documents.prd.content.slice(0, 7500)}`);
  }
  if (includeArch && project.documents?.architecture?.content?.trim()) {
    parts.push(`\nSaved Technical Architecture (v${project.documents.architecture.version || 1}):\n${project.documents.architecture.content.slice(0, 7500)}`);
  }
  return parts.join('\n');
}

function extractCitations(interaction) {
  const seen = new Set();
  const sources = [];
  for (const step of interaction.steps ?? []) {
    if (step.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block.type === 'text') {
          for (const ann of block.annotations ?? []) {
            if (ann.type === 'url_citation' && ann.url && isSafeHttpUrl(ann.url) && !seen.has(ann.url)) {
              seen.add(ann.url);
              sources.push({
                url: ann.url,
                title: typeof ann.title === 'string' && ann.title.trim() ? ann.title.trim() : ann.url,
              });
            }
          }
        }
      }
    }
  }
  return sources;
}

function buildSectionInstruction(section, existingContent, instructions) {
  if (!section && !instructions) return '';
  const bits = [];
  if (section) {
    bits.push(
      `Revise ONLY the section titled "${section}". Return the complete updated document with every other existing section preserved verbatim and only "${section}" regenerated thoroughly.`,
    );
  }
  if (instructions) {
    bits.push(`User revision instructions: ${instructions}`);
  }
  if (existingContent?.trim()) {
    bits.push(`\nExisting Document to Preserve/Revise:\n${existingContent.slice(0, 12000)}`);
  }
  return `\n\n${bits.join('\n')}`;
}

export function createGeminiService(repoRoot) {
  async function runTextInteraction({ systemInstruction, input, tools, onDelta }) {
    const ai = getClient();
    const { model } = getGeminiConfig();

    const params = {
      model,
      input,
      system_instruction: systemInstruction,
      store: false,
      ...(tools ? { tools } : {}),
    };

    if (onDelta) {
      return withTimeoutAndRetry(async () => {
        const stream = await ai.interactions.create({ ...params, stream: true });
        let fullText = '';
        const sources = [];
        const seen = new Set();

        for await (const event of stream) {
          if (event.event_type === 'step.delta' && event.delta?.type === 'text' && event.delta.text) {
            fullText += event.delta.text;
            onDelta(event.delta.text);
          } else if (event.event_type === 'interaction.completed' && event.interaction) {
            for (const s of extractCitations(event.interaction)) {
              if (!seen.has(s.url)) {
                seen.add(s.url);
                sources.push(s);
              }
            }
          }
        }
        if (!fullText.trim()) {
          throw new HttpError(502, 'Gemini returned an empty response. Please try again.');
        }
        return { text: fullText.trim(), sources };
      }, { retries: 0 });
    }

    return withTimeoutAndRetry(async () => {
      const interaction = await ai.interactions.create(params);
      const text = (interaction.output_text || '').trim();
      if (!text) {
        throw new HttpError(502, 'Gemini returned an empty response. Please try again.');
      }
      return { text, sources: extractCitations(interaction) };
    });
  }

  async function generateBrief(project, { section = '', instructions = '', onDelta = null } = {}) {
    const systemInstruction = `You are a senior AI product strategist helping a builder turn a raw idea into a crisp, realistic Product Brief.
Rules:
- Ground every recommendation in the user's actual idea, target audience, platform, budget, and experience level.
- Never fabricate market statistics, customer interviews, revenue numbers, or competitor claims. Clearly mark assumptions.
- Output clean, readable Markdown with these exact 12 H2 sections:
  1. ## Product Overview
  2. ## Problem Statement
  3. ## Proposed Solution
  4. ## Target Users
  5. ## Main User Personas
  6. ## Core Value Proposition
  7. ## Key Features
  8. ## Recommended MVP Features
  9. ## Future Features
  10. ## Potential Challenges
  11. ## Risks and Assumptions
  12. ## Recommended Next Steps
- Keep prose concise, concrete, and immediately usable for planning.`;

    const input = `Generate a structured Product Brief for this project:\n\n${buildProjectContext(project, {
      includeBrief: false,
      includeResearch: false,
      includePrd: false,
    })}${buildSectionInstruction(section, project.documents?.brief?.content, instructions)}`;

    const result = await runTextInteraction({ systemInstruction, input, onDelta });
    return { content: result.text };
  }

  async function generateResearch(project, { section = '', instructions = '', useSearch = true, onDelta = null } = {}) {
    const today = new Date().toISOString().slice(0, 10);
    const methodology = getTemplateMethodology(repoRoot, 'research');
    const systemInstruction = `You are a rigorous product researcher following the repository's Deep Research methodology.
Today's date is ${today}.
Critical Honesty Rules:
- Do NOT invent competitor names, market sizes, statistics, pricing, or customer interview findings.
- When Google Search grounding returns verified web sources, distinguish clearly between **Sourced Findings** (naming the source and date) and **AI-Generated Hypotheses (Unverified — requires validation)**.
- When no external sources confirm a claim, explicitly label it as an AI-generated hypothesis or research question to validate.
Output clean Markdown with these exact H2 sections:
1. ## Research Status & Limitations
2. ## Target Customer Analysis
3. ## Potential Customer Problems
4. ## Competitor Research Questions
5. ## Competitor Comparison Framework
6. ## Market Opportunity Hypotheses
7. ## Product Differentiation Opportunities
8. ## Risks and Possible Limitations
9. ## User Validation Questions
10. ## Suggested Validation Experiments
11. ## Handoff Context

Methodology reference from part1-deepresearch.md:
${methodology.slice(0, 1800)}`;

    const input = `Conduct structured market & user research for this project:\n\n${buildProjectContext(project, {
      includeBrief: true,
      includeResearch: false,
      includePrd: false,
    })}${buildSectionInstruction(section, project.documents?.research?.content, instructions)}`;

    let result;
    let grounded = false;
    if (useSearch) {
      try {
        result = await runTextInteraction({
          systemInstruction,
          input,
          tools: [{ type: 'google_search' }],
          onDelta,
        });
        grounded = result.sources.length > 0;
      } catch (err) {
        // If search grounding is unsupported for the configured model/key, fall back clearly to ungrounded hypotheses
        if (err instanceof HttpError && (err.status === 400 || err.status === 403 || err.status === 502) && !onDelta) {
          result = await runTextInteraction({ systemInstruction, input });
          grounded = false;
        } else {
          throw err;
        }
      }
    } else {
      result = await runTextInteraction({ systemInstruction, input, onDelta });
    }

    const headerNote = grounded
      ? `> Grounding note: External Google Search sources were returned on ${today}. Review cited sources below and separate sourced facts from strategic hypotheses.\n\n`
      : `> Grounding note (${today}): No external web sources were verified in this run. Treat market statements, competitor categories, and opportunity statements below as AI-generated hypotheses requiring validation with real users and primary sources.\n\n`;

    const hasNote = result.text.startsWith('> Grounding note');
    return {
      content: hasNote ? result.text : headerNote + result.text,
      grounded,
      sources: result.sources,
      generatedAt: new Date().toISOString(),
    };
  }

  async function generatePrd(project, { section = '', instructions = '', onDelta = null } = {}) {
    const methodology = getTemplateMethodology(repoRoot, 'prd');
    const contract = getDocumentContractExcerpt(repoRoot);
    const systemInstruction = `You are a senior product manager writing a developer-ready Product Requirements Document (PRD), grounded in the repository's part2-prd-mvp.md methodology.
Rules:
- Reuse the project's saved Idea, Product Brief, Research notes, and Project Memory decisions without asking the user to repeat them.
- Tailor tone and detail to the user's technical experience level (${project.idea?.experience || 'In Between'}).
- Clearly mark assumptions and out-of-scope items. Never fabricate verified metrics or customer research.
- Output clean Markdown covering these exact 18 H2 sections (plus Handoff Context and the final JSON metadata block):
  1. ## Executive Summary
  2. ## Product Vision
  3. ## Problem Statement
  4. ## Goals and Objectives
  5. ## Target Audience
  6. ## User Personas
  7. ## User Stories
  8. ## Functional Requirements
  9. ## Non-Functional Requirements
  10. ## Core Features
  11. ## Feature Priorities
  12. ## User Flows
  13. ## Edge Cases
  14. ## Constraints and Assumptions
  15. ## MVP Scope
  16. ## Out-of-Scope Features
  17. ## Success Metrics
  18. ## Acceptance Criteria
  19. ## Handoff Context
- End with a valid fenced \`\`\`json code block matching the vibeworkflow PRD contract:
  { "schemaVersion": 1, "documentType": "prd", "appName": "${project.name.replace(/"/g, '\\"')}", "oneLiner": "...", "targetUsers": "...", "mustHave": ["..."] }

Methodology reference from part2-prd-mvp.md:
${methodology.slice(0, 1600)}

Contract reference:
${contract.slice(0, 1000)}`;

    const input = `Generate a complete PRD for this project:\n\n${buildProjectContext(project, {
      includeBrief: true,
      includeResearch: true,
      includePrd: false,
    })}${buildSectionInstruction(section, project.documents?.prd?.content, instructions)}`;

    const result = await runTextInteraction({ systemInstruction, input, onDelta });
    return ensurePrdMetaBlock(result.text, project);
  }

  async function generateArchitecture(project, { section = '', instructions = '', onDelta = null } = {}) {
    const methodology = getTemplateMethodology(repoRoot, 'techdesign');
    const contract = getDocumentContractExcerpt(repoRoot);
    const systemInstruction = `You are a principal software architect designing a practical, maintainable technical architecture grounded in the repository's part3-tech-design-mvp.md methodology.
Rules:
- Tailor the recommended stack strictly to the project's actual requirements (platform, budget, team experience, MVP scope). Do NOT blindly prescribe the same stack for every app.
- Explain clearly WHY each major technology or architectural decision was chosen, and compare viable trade-offs.
- Include a readable, maintainable architecture diagram inside a \`\`\`mermaid fenced code block (flowchart TD) OR clean ASCII box diagram.
- Output clean Markdown with these H2 sections:
  1. ## Recommended Technology Stack
  2. ## Architecture Diagram
  3. ## Frontend Architecture
  4. ## Backend Architecture
  5. ## Database Recommendation
  6. ## Data Models and Relationships
  7. ## API Endpoint Design
  8. ## Authentication Approach
  9. ## Authorization and Access Rules
  10. ## File Storage Strategy
  11. ## Third-Party Integrations
  12. ## Security Considerations
  13. ## Scalability Considerations
  14. ## Deployment Approach
  15. ## Important Technical Trade-Offs
  16. ## Handoff Context
- End with a valid fenced \`\`\`json code block matching the vibeworkflow Tech Design contract:
  { "schemaVersion": 1, "documentType": "techdesign", "appName": "${project.name.replace(/"/g, '\\"')}", "stack": { "frontend": "...", "backend": "...", "database": "...", "auth": "...", "styling": "...", "deployment": "..." }, "commands": { "setup": "...", "dev": "...", "test": "...", "build": "..." } }

Methodology reference from part3-tech-design-mvp.md:
${methodology.slice(0, 1600)}

Contract reference:
${contract.slice(0, 1000)}`;

    const input = `Design a practical technical architecture for this project:\n\n${buildProjectContext(project, {
      includeBrief: true,
      includeResearch: true,
      includePrd: true,
      includeArch: false,
    })}${buildSectionInstruction(section, project.documents?.architecture?.content, instructions)}`;

    const result = await runTextInteraction({ systemInstruction, input, onDelta });
    const withMeta = ensureTechMetaBlock(result.text, project);
    return {
      content: withMeta.content,
      meta: withMeta.meta,
      diagram: extractArchitectureDiagram(withMeta.content),
    };
  }

  async function generateTasks(project, { instructions = '' } = {}) {
    const ai = getClient();
    const { model } = getGeminiConfig();

    const taskSchema = {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
              phase: {
                type: 'string',
                enum: [
                  'Project setup',
                  'Design and foundations',
                  'Database and backend',
                  'Frontend implementation',
                  'Core functionality',
                  'Integrations',
                  'Testing and quality assurance',
                  'Deployment and launch',
                ],
              },
              dependencies: {
                type: 'array',
                items: { type: 'string' },
              },
              acceptanceCriteria: {
                type: 'array',
                items: { type: 'string' },
              },
              complexity: { type: 'string', enum: ['XS', 'S', 'M', 'L', 'XL'] },
            },
            required: ['title', 'description', 'priority', 'phase', 'dependencies', 'acceptanceCriteria', 'complexity'],
          },
        },
      },
      required: ['tasks'],
    };

    const systemInstruction = `You are a technical lead converting a project's PRD and Technical Architecture into an actionable, sequenced MVP development roadmap.
Rules:
- Generate 16 to 28 concrete, realistic engineering tasks spanning all 8 phases where relevant.
- Never claim code is already built. Every task starts as unstarted work.
- Acceptance criteria must be specific, testable outcomes.
- Dependencies should reference earlier task titles concisely.`;

    const input = `Generate a phased development task roadmap for this project:\n\n${buildProjectContext(project, {
      includeBrief: true,
      includeResearch: false,
      includePrd: true,
      includeArch: true,
    })}${instructions ? `\n\nAdditional planning guidance: ${instructions}` : ''}`;

    const parsed = await withTimeoutAndRetry(async () => {
      const interaction = await ai.interactions.create({
        model,
        input,
        system_instruction: systemInstruction,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: taskSchema,
        },
      });
      const raw = (interaction.output_text || '').trim();
      if (!raw) throw new HttpError(502, 'Gemini returned an empty roadmap response.');
      let json;
      try {
        json = JSON.parse(raw);
      } catch {
        throw new HttpError(502, 'Gemini returned malformed JSON for the development roadmap.');
      }
      if (!json || !Array.isArray(json.tasks) || json.tasks.length === 0) {
        throw new HttpError(502, 'Gemini returned no tasks in the roadmap response.');
      }
      return json;
    });

    const validTasks = parsed.tasks
      .filter((t) => t && typeof t.title === 'string' && t.title.trim())
      .map((t) => ({
        title: t.title.trim().slice(0, 200),
        description: String(t.description || '').trim().slice(0, 2000),
        priority: ['P0', 'P1', 'P2'].includes(t.priority) ? t.priority : 'P1',
        phase: String(t.phase || 'Core functionality').trim().slice(0, 100),
        dependencies: Array.isArray(t.dependencies) ? t.dependencies.map(String).slice(0, 12) : [],
        acceptanceCriteria: Array.isArray(t.acceptanceCriteria) ? t.acceptanceCriteria.map(String).slice(0, 12) : [],
        complexity: ['XS', 'S', 'M', 'L', 'XL'].includes(t.complexity) ? t.complexity : 'M',
        status: 'Not Started',
      }));

    if (validTasks.length === 0) {
      throw new HttpError(502, 'Gemini returned no valid tasks.');
    }
    return validTasks;
  }

  return {
    getConfig: getGeminiConfig,
    generateBrief,
    generateResearch,
    generatePrd,
    generateArchitecture,
    generateTasks,
  };
}
