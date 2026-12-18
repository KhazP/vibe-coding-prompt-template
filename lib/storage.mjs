import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { HttpError, VALID_DOC_TYPES, VALID_PROJECT_STATUSES, isSafeHttpUrl, isValidId } from './validation.mjs';

const MAX_VERSIONS_PER_DOC = 20;
const MAX_ACTIVITY_ENTRIES = 100;

function createEmptyDocument() {
  return {
    content: '',
    version: 0,
    versions: [],
    updatedAt: null,
    source: null,
  };
}

function nowIso() {
  return new Date().toISOString();
}

function appendActivity(project, type, summary) {
  const list = Array.isArray(project.activity) ? project.activity : [];
  list.unshift({
    id: randomUUID(),
    type,
    summary: String(summary).slice(0, 300),
    createdAt: nowIso(),
  });
  project.activity = list.slice(0, MAX_ACTIVITY_ENTRIES);
}

function computeProgress(project) {
  const stages = {
    idea: Boolean(project.idea?.rawIdea?.trim()),
    brief: Boolean(project.documents?.brief?.content?.trim()),
    research: Boolean(project.documents?.research?.content?.trim()),
    prd: Boolean(project.documents?.prd?.content?.trim()),
    architecture: Boolean(project.documents?.architecture?.content?.trim()),
    tasks: Array.isArray(project.tasks) && project.tasks.length > 0,
  };
  const completedStages = Object.values(stages).filter(Boolean).length;
  const totalStages = Object.keys(stages).length;
  const tasks = Array.isArray(project.tasks) ? project.tasks : [];
  const taskCounts = {
    total: tasks.length,
    notStarted: tasks.filter((t) => t.status === 'Not Started').length,
    inProgress: tasks.filter((t) => t.status === 'In Progress').length,
    completed: tasks.filter((t) => t.status === 'Completed').length,
    blocked: tasks.filter((t) => t.status === 'Blocked').length,
  };
  return {
    stages,
    completedStages,
    totalStages,
    stagePercent: Math.round((completedStages / totalStages) * 100),
    taskCounts,
    taskPercent: taskCounts.total > 0 ? Math.round((taskCounts.completed / taskCounts.total) * 100) : 0,
  };
}

function deriveStatus(project) {
  const p = computeProgress(project);
  if (p.taskCounts.total > 0 && p.taskCounts.completed === p.taskCounts.total) return 'completed';
  if (p.taskCounts.inProgress > 0 || p.taskCounts.completed > 0) return 'building';
  if (p.stages.tasks) return 'planning';
  if (p.stages.architecture) return 'architecture';
  if (p.stages.prd) return 'prd';
  if (p.stages.research) return 'research';
  if (p.stages.brief) return 'brief';
  return 'idea';
}

function normalizeProject(raw) {
  if (!raw || typeof raw !== 'object' || !isValidId(raw.id)) return null;
  const docs = raw.documents && typeof raw.documents === 'object' ? raw.documents : {};
  const project = {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Untitled Project',
    status: VALID_PROJECT_STATUSES.has(raw.status) ? raw.status : 'idea',
    statusManual: raw.statusManual === true,
    createdAt: raw.createdAt || nowIso(),
    updatedAt: raw.updatedAt || raw.createdAt || nowIso(),
    idea: {
      rawIdea: raw.idea?.rawIdea || '',
      problem: raw.idea?.problem || '',
      targetAudience: raw.idea?.targetAudience || '',
      industry: raw.idea?.industry || '',
      platform: raw.idea?.platform || 'Web',
      budget: raw.idea?.budget || '',
      experience: raw.idea?.experience || 'In Between',
      requirements: raw.idea?.requirements || '',
    },
    documents: {
      brief: { ...createEmptyDocument(), ...(docs.brief || {}) },
      research: {
        ...createEmptyDocument(),
        grounded: false,
        sources: [],
        generatedAt: null,
        ...(docs.research || {}),
        sources: Array.isArray(docs.research?.sources)
          ? docs.research.sources.filter((s) => s && isSafeHttpUrl(s.url))
          : [],
      },
      prd: { ...createEmptyDocument(), meta: null, ...(docs.prd || {}) },
      architecture: { ...createEmptyDocument(), meta: null, diagram: '', ...(docs.architecture || {}) },
    },
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
    decisions: Array.isArray(raw.decisions) ? raw.decisions : [],
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    activity: Array.isArray(raw.activity) ? raw.activity : [],
  };
  project.progress = computeProgress(project);
  return project;
}

/**
 * File-backed JSON project store with atomic writes and safe path confinement.
 * Designed as an isolated repository layer so a SQL/cloud database can replace it later.
 */
export function createProjectStore(dataDir) {
  const baseDir = resolve(dataDir);
  const projectsDir = join(baseDir, 'projects');

  function ensureDirs() {
    mkdirSync(projectsDir, { recursive: true });
  }

  function projectPath(id) {
    if (!isValidId(id)) {
      throw new HttpError(400, 'Invalid project ID.');
    }
    const resolved = resolve(projectsDir, `${id}.json`);
    if (!resolved.startsWith(projectsDir + sep)) {
      throw new HttpError(400, 'Invalid project path.');
    }
    return resolved;
  }

  function writeAtomic(filePath, data) {
    ensureDirs();
    const tmp = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    renameSync(tmp, filePath);
  }

  function save(project) {
    project.updatedAt = nowIso();
    if (!project.statusManual) {
      project.status = deriveStatus(project);
    }
    const toPersist = { ...project };
    delete toPersist.progress;
    writeAtomic(projectPath(project.id), toPersist);
    return normalizeProject(toPersist);
  }

  function readRaw(id) {
    const filePath = projectPath(id);
    if (!existsSync(filePath)) return null;
    try {
      const content = readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(content);
      return normalizeProject(parsed);
    } catch {
      return null;
    }
  }

  function listProjects() {
    ensureDirs();
    const projects = [];
    for (const entry of readdirSync(projectsDir)) {
      if (!entry.endsWith('.json') || entry.includes('.tmp-')) continue;
      const id = entry.slice(0, -'.json'.length);
      if (!isValidId(id)) continue;
      const project = readRaw(id);
      if (project) projects.push(project);
    }
    projects.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    return projects;
  }

  function summarizeProject(project) {
    return {
      id: project.id,
      name: project.name,
      status: project.status,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      platform: project.idea?.platform || 'Web',
      industry: project.idea?.industry || '',
      rawIdeaPreview: (project.idea?.rawIdea || '').slice(0, 180),
      progress: project.progress,
      decisionCount: project.decisions.length,
    };
  }

  function getRecentDocuments(projects, limit = 8) {
    const docs = [];
    const labels = {
      brief: 'Product Brief',
      research: 'Research Notes',
      prd: 'PRD',
      architecture: 'Technical Architecture',
    };
    for (const project of projects) {
      for (const docType of VALID_DOC_TYPES) {
        const doc = project.documents?.[docType];
        if (doc?.content?.trim() && doc.updatedAt) {
          docs.push({
            projectId: project.id,
            projectName: project.name,
            docType,
            label: labels[docType],
            version: doc.version || 1,
            source: doc.source || 'user',
            updatedAt: doc.updatedAt,
          });
        }
      }
    }
    docs.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    return docs.slice(0, limit);
  }

  function getProject(id) {
    const project = readRaw(id);
    if (!project) throw new HttpError(404, 'Project not found.');
    return project;
  }

  function createProject({ name, idea, notes = '' }) {
    const id = randomUUID();
    const timestamp = nowIso();
    const project = normalizeProject({
      id,
      name,
      status: 'idea',
      statusManual: false,
      createdAt: timestamp,
      updatedAt: timestamp,
      idea,
      documents: {},
      tasks: [],
      decisions: [],
      notes,
      activity: [
        {
          id: randomUUID(),
          type: 'project_created',
          summary: `Created project "${name}"`,
          createdAt: timestamp,
        },
      ],
    });
    return save(project);
  }

  function updateProject(id, patch) {
    const project = getProject(id);
    if (patch.name !== undefined && patch.name.trim()) {
      project.name = patch.name.trim().slice(0, 120);
      appendActivity(project, 'project_updated', `Renamed project to "${project.name}"`);
    }
    if (patch.idea) {
      project.idea = { ...project.idea, ...patch.idea };
      appendActivity(project, 'idea_updated', 'Updated project idea details');
    }
    if (patch.notes !== undefined) {
      project.notes = patch.notes;
      appendActivity(project, 'memory_updated', 'Updated project memory notes');
    }
    if (patch.status !== undefined) {
      if (patch.status === 'auto') {
        project.statusManual = false;
      } else if (VALID_PROJECT_STATUSES.has(patch.status)) {
        project.status = patch.status;
        project.statusManual = true;
        appendActivity(project, 'status_changed', `Changed project status to "${patch.status}"`);
      }
    }
    return save(project);
  }

  function deleteProject(id) {
    const filePath = projectPath(id);
    if (!existsSync(filePath)) {
      throw new HttpError(404, 'Project not found.');
    }
    unlinkSync(filePath);
    return { deleted: true, id };
  }

  function saveDocument(id, docType, { content, source = 'user', label = '', extra = {} }) {
    if (!VALID_DOC_TYPES.has(docType)) {
      throw new HttpError(400, 'Invalid document type.');
    }
    const project = getProject(id);
    const current = project.documents[docType] || createEmptyDocument();
    const nextContent = typeof content === 'string' ? content : '';
    const nextVersion = (current.version || 0) + 1;
    const timestamp = nowIso();

    const versions = Array.isArray(current.versions) ? [...current.versions] : [];
    if (current.content && current.content.trim() && current.content !== nextContent) {
      versions.unshift({
        version: current.version || 1,
        content: current.content,
        source: current.source || 'user',
        savedAt: current.updatedAt || timestamp,
        label: current.lastLabel || `Version ${current.version || 1}`,
      });
    }

    const updatedDoc = {
      ...current,
      ...extra,
      content: nextContent,
      version: nextVersion,
      updatedAt: timestamp,
      source,
      lastLabel: label || (source === 'ai' ? 'Generated with Gemini' : 'Manual edit'),
      versions: versions.slice(0, MAX_VERSIONS_PER_DOC),
    };

    if (docType === 'research' && extra.sources) {
      updatedDoc.sources = extra.sources.filter((s) => s && isSafeHttpUrl(s.url));
    }

    project.documents[docType] = updatedDoc;
    const docNames = {
      brief: 'Product Brief',
      research: 'Research',
      prd: 'PRD',
      architecture: 'Technical Architecture',
    };
    const actionLabel = source === 'ai' ? 'Generated' : 'Saved';
    appendActivity(project, `doc_${docType}`, `${actionLabel} ${docNames[docType]} (v${nextVersion})`);
    return save(project);
  }

  function restoreDocumentVersion(id, docType, versionNumber) {
    if (!VALID_DOC_TYPES.has(docType)) {
      throw new HttpError(400, 'Invalid document type.');
    }
    const project = getProject(id);
    const doc = project.documents[docType];
    if (!doc || !Array.isArray(doc.versions)) {
      throw new HttpError(404, 'Document version not found.');
    }
    const found = doc.versions.find((v) => v.version === Number(versionNumber));
    if (!found) {
      throw new HttpError(404, `Version ${versionNumber} not found.`);
    }
    return saveDocument(id, docType, {
      content: found.content,
      source: 'restore',
      label: `Restored from v${found.version}`,
    });
  }

  function replaceTasks(id, tasks, source = 'ai') {
    const project = getProject(id);
    const timestamp = nowIso();
    const normalized = tasks.map((t) => ({
      id: isValidId(t.id) ? t.id : randomUUID(),
      title: String(t.title || '').trim().slice(0, 200),
      description: String(t.description || '').trim().slice(0, 2000),
      priority: String(t.priority || 'Medium').trim(),
      phase: String(t.phase || 'Core functionality').trim().slice(0, 100),
      dependencies: Array.isArray(t.dependencies) ? t.dependencies.map((d) => String(d).trim()).filter(Boolean) : [],
      acceptanceCriteria: Array.isArray(t.acceptanceCriteria)
        ? t.acceptanceCriteria.map((c) => String(c).trim()).filter(Boolean)
        : [],
      complexity: String(t.complexity || 'M').trim(),
      status: t.status || 'Not Started',
      updatedAt: timestamp,
    }));
    project.tasks = normalized;
    appendActivity(
      project,
      'tasks_generated',
      source === 'ai'
        ? `Generated ${normalized.length} development tasks with Gemini`
        : `Updated development roadmap (${normalized.length} tasks)`,
    );
    return save(project);
  }

  function addTask(id, taskInput) {
    const project = getProject(id);
    const task = {
      id: randomUUID(),
      ...taskInput,
      updatedAt: nowIso(),
    };
    project.tasks.push(task);
    appendActivity(project, 'task_added', `Added task "${task.title}"`);
    return { project: save(project), task };
  }

  function updateTask(id, taskId, patch) {
    if (!isValidId(taskId)) throw new HttpError(400, 'Invalid task ID.');
    const project = getProject(id);
    const idx = project.tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) throw new HttpError(404, 'Task not found.');
    const previous = project.tasks[idx];
    const updated = {
      ...previous,
      ...patch,
      id: previous.id,
      updatedAt: nowIso(),
    };
    project.tasks[idx] = updated;
    if (patch.status && patch.status !== previous.status) {
      appendActivity(project, 'task_status', `Marked "${updated.title}" as ${updated.status}`);
    } else {
      appendActivity(project, 'task_updated', `Updated task "${updated.title}"`);
    }
    return { project: save(project), task: updated };
  }

  function deleteTask(id, taskId) {
    if (!isValidId(taskId)) throw new HttpError(400, 'Invalid task ID.');
    const project = getProject(id);
    const idx = project.tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) throw new HttpError(404, 'Task not found.');
    const [removed] = project.tasks.splice(idx, 1);
    appendActivity(project, 'task_deleted', `Removed task "${removed.title}"`);
    return save(project);
  }

  function addDecision(id, decisionInput) {
    const project = getProject(id);
    const entry = {
      id: randomUUID(),
      ...decisionInput,
      createdAt: nowIso(),
    };
    project.decisions.unshift(entry);
    appendActivity(project, 'decision_added', `Recorded decision: "${entry.title}"`);
    return { project: save(project), decision: entry };
  }

  function deleteDecision(id, decisionId) {
    if (!isValidId(decisionId)) throw new HttpError(400, 'Invalid decision ID.');
    const project = getProject(id);
    const idx = project.decisions.findIndex((d) => d.id === decisionId);
    if (idx === -1) throw new HttpError(404, 'Decision not found.');
    const [removed] = project.decisions.splice(idx, 1);
    appendActivity(project, 'decision_deleted', `Removed decision: "${removed.title}"`);
    return save(project);
  }

  return {
    baseDir,
    projectsDir,
    listProjects,
    summarizeProject,
    getRecentDocuments,
    getProject,
    createProject,
    updateProject,
    deleteProject,
    saveDocument,
    restoreDocumentVersion,
    replaceTasks,
    addTask,
    updateTask,
    deleteTask,
    addDecision,
    deleteDecision,
  };
}
