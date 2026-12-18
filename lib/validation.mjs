export const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

export const VALID_PLATFORMS = new Set(['Web', 'Mobile', 'Both']);
export const VALID_EXPERIENCE = new Set(['Vibe-coder (No/Low Code)', 'In Between', 'Developer']);
export const VALID_PROJECT_STATUSES = new Set([
  'idea',
  'brief',
  'research',
  'prd',
  'architecture',
  'planning',
  'building',
  'completed',
]);
export const VALID_DOC_TYPES = new Set(['brief', 'research', 'prd', 'architecture']);
export const VALID_TASK_STATUSES = new Set(['Not Started', 'In Progress', 'Completed', 'Blocked']);
export const VALID_PRIORITIES = new Set(['P0', 'P1', 'P2', 'Critical', 'High', 'Medium', 'Low']);
export const VALID_COMPLEXITIES = new Set(['XS', 'S', 'M', 'L', 'XL']);

const PROJECT_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

export class HttpError extends Error {
  constructor(status, message, details = undefined) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.details = details;
  }
}

export function isValidId(value) {
  return typeof value === 'string' && PROJECT_ID_RE.test(value);
}

export function cleanString(value, maxLength = 5000) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'Expected a string value.');
  return value.trim().slice(0, maxLength);
}

export function safeSlug(name) {
  const cleaned = String(name || 'project')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'project';
}

export function safeAppName(name) {
  const cleaned = String(name || 'Untitled Project').trim().slice(0, 80);
  return cleaned || 'Untitled Project';
}

export function isSafeHttpUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new HttpError(413, 'Request body is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (total === 0) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, 'Request body must be a JSON object.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'Request body contains invalid JSON.'));
      }
    });

    req.on('error', () => {
      reject(new HttpError(400, 'Failed to read request body.'));
    });
  });
}

export function validateIdeaInput(raw = {}, { requireIdea = false } = {}) {
  const rawIdea = cleanString(raw.rawIdea, 12000);
  if (requireIdea && !rawIdea) {
    throw new HttpError(400, 'Please enter your product idea before continuing.');
  }
  const platform = cleanString(raw.platform, 40) || 'Web';
  if (!VALID_PLATFORMS.has(platform)) {
    throw new HttpError(400, 'Platform must be Web, Mobile, or Both.');
  }
  const experience = cleanString(raw.experience, 60) || 'In Between';
  const safeExperience = VALID_EXPERIENCE.has(experience) ? experience : 'In Between';

  return {
    rawIdea,
    problem: cleanString(raw.problem, 4000),
    targetAudience: cleanString(raw.targetAudience, 2000),
    industry: cleanString(raw.industry, 200),
    platform,
    budget: cleanString(raw.budget, 200),
    experience: safeExperience,
    requirements: cleanString(raw.requirements, 4000),
  };
}

export function validateProjectCreate(body) {
  const name = cleanString(body.name, 120);
  const idea = validateIdeaInput(body.idea || body, { requireIdea: false });
  const finalName = name || (idea.rawIdea ? idea.rawIdea.slice(0, 56).replace(/\s+\S*$/, '') : 'Untitled Project');
  return {
    name: safeAppName(finalName),
    idea,
    notes: cleanString(body.notes, 10000),
  };
}

export function validateTaskInput(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.title !== undefined) {
    const title = cleanString(body.title, 200);
    if (!title) throw new HttpError(400, 'Task title is required.');
    out.title = title;
  }
  if (!partial || body.description !== undefined) {
    out.description = cleanString(body.description, 2000);
  }
  if (!partial || body.priority !== undefined) {
    const priority = cleanString(body.priority, 20) || 'Medium';
    out.priority = VALID_PRIORITIES.has(priority) ? priority : 'Medium';
  }
  if (!partial || body.phase !== undefined) {
    out.phase = cleanString(body.phase, 100) || 'Core functionality';
  }
  if (!partial || body.dependencies !== undefined) {
    if (Array.isArray(body.dependencies)) {
      out.dependencies = body.dependencies.map((d) => cleanString(String(d), 160)).filter(Boolean).slice(0, 20);
    } else if (typeof body.dependencies === 'string') {
      out.dependencies = body.dependencies.split(',').map((d) => d.trim()).filter(Boolean).slice(0, 20);
    } else if (!partial) {
      out.dependencies = [];
    }
  }
  if (!partial || body.acceptanceCriteria !== undefined) {
    if (Array.isArray(body.acceptanceCriteria)) {
      out.acceptanceCriteria = body.acceptanceCriteria.map((c) => cleanString(String(c), 400)).filter(Boolean).slice(0, 20);
    } else if (typeof body.acceptanceCriteria === 'string') {
      out.acceptanceCriteria = body.acceptanceCriteria.split('\n').map((c) => c.replace(/^[-*]\s*/, '').trim()).filter(Boolean).slice(0, 20);
    } else if (!partial) {
      out.acceptanceCriteria = [];
    }
  }
  if (!partial || body.complexity !== undefined) {
    const complexity = cleanString(body.complexity, 10) || 'M';
    out.complexity = VALID_COMPLEXITIES.has(complexity) ? complexity : 'M';
  }
  if (!partial || body.status !== undefined) {
    const status = cleanString(body.status, 30) || 'Not Started';
    if (!VALID_TASK_STATUSES.has(status)) {
      throw new HttpError(400, 'Invalid task status.');
    }
    out.status = status;
  }
  return out;
}

export function validateDecisionInput(body) {
  const title = cleanString(body.title, 200);
  const decision = cleanString(body.decision, 2000);
  const rationale = cleanString(body.rationale, 2000);
  if (!title || !decision) {
    throw new HttpError(400, 'Both decision title and decision summary are required.');
  }
  return { title, decision, rationale };
}

export function createRateLimiter({ windowMs = 60_000, max = 15 } = {}) {
  const hits = new Map();

  return function check(key) {
    const now = Date.now();
    const bucket = hits.get(key) || [];
    const recent = bucket.filter((ts) => now - ts < windowMs);
    if (recent.length >= max) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
      return { allowed: false, retryAfterSec };
    }
    recent.push(now);
    hits.set(key, recent);

    if (hits.size > 500) {
      for (const [k, v] of hits.entries()) {
        if (v.every((ts) => now - ts >= windowMs)) hits.delete(k);
      }
    }
    return { allowed: true, retryAfterSec: 0 };
  };
}
