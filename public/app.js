import { createIcon } from './icons.js';
import { extractMarkdownHeadings, renderMarkdownToElement } from './markdown.js';

const STATUS_LABELS = {
  idea: 'Idea',
  brief: 'Brief Ready',
  research: 'Researched',
  prd: 'PRD Ready',
  architecture: 'Architected',
  planning: 'Roadmap Ready',
  building: 'In Progress',
  completed: 'Completed',
};

const WORKSPACE_TABS = [
  { id: 'overview', label: 'Overview', icon: 'folder' },
  { id: 'idea', label: 'Idea Lab', icon: 'lightbulb' },
  { id: 'research', label: 'Research', icon: 'search' },
  { id: 'prd', label: 'PRD', icon: 'fileText' },
  { id: 'architecture', label: 'Architecture', icon: 'layers' },
  { id: 'roadmap', label: 'Roadmap', icon: 'checkSquare' },
  { id: 'memory', label: 'Memory & Export', icon: 'database' },
];

const TASK_PHASES = [
  'Project setup',
  'Design and foundations',
  'Database and backend',
  'Frontend implementation',
  'Core functionality',
  'Integrations',
  'Testing and quality assurance',
  'Deployment and launch',
];

const TASK_STATUSES = ['Not Started', 'In Progress', 'Completed', 'Blocked'];

const state = {
  status: { aiConfigured: false, model: 'gemini-4-hydrogen', cliAvailable: false, cliVersion: null },
  projects: [],
  recentDocuments: [],
  stats: { projectCount: 0, completedDocs: 0, totalTasks: 0, completedTasks: 0 },
  activeProject: null,
  route: { view: 'dashboard', projectId: null, tab: 'overview' },
  templatesData: null,
  docMode: {}, // docType -> 'preview' | 'edit' | 'history'
  streaming: {}, // `${projectId}:${stage}` -> { active, text, error }
  taskFilter: { status: 'All', phase: 'All', search: '' },
};

// Tiny safe DOM builder (never uses innerHTML)
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'className') {
      node.className = value;
    } else if (key === 'dataset' && typeof value === 'object') {
      for (const [dk, dv] of Object.entries(value)) node.dataset[dk] = dv;
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'required' || key === 'hidden') {
      node[key] = Boolean(value);
    } else if (key === 'value') {
      node.value = value;
    } else {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    if (child instanceof Node) {
      node.appendChild(child);
    } else {
      node.appendChild(document.createTextNode(String(child)));
    }
  }
  return node;
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatRelative(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return formatDate(iso);
}

function showToast(message, isError = false) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const toast = el('div', { className: `toast${isError ? ' error' : ''}` }, message);
  root.appendChild(toast);
  setTimeout(() => toast.remove(), isError ? 5200 : 3200);
}

async function apiRequest(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  let payload = null;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    payload = await res.json();
  } else {
    payload = { error: await res.text() };
  }
  if (!res.ok) {
    throw new Error(payload?.error || `Request failed (${res.status}).`);
  }
  return payload;
}

function closeMobileSidebar() {
  document.getElementById('sidebar')?.classList.remove('open');
  const bd = document.getElementById('sidebar-backdrop');
  if (bd) bd.hidden = true;
}

function openMobileSidebar() {
  document.getElementById('sidebar')?.classList.add('open');
  const bd = document.getElementById('sidebar-backdrop');
  if (bd) bd.hidden = false;
}

function closeModal() {
  const root = document.getElementById('modal-root');
  if (root) root.replaceChildren();
}

function showModal({ title, body, actions }) {
  const root = document.getElementById('modal-root');
  const card = el(
    'div',
    { className: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    el(
      'div',
      { className: 'modal-header' },
      el('h2', { className: 'modal-title' }, title),
      el('button', { type: 'button', className: 'icon-btn', 'aria-label': 'Close dialog', onClick: closeModal }, createIcon('x', 16)),
    ),
    body,
    actions ? el('div', { className: 'modal-actions' }, actions) : null,
  );
  const backdrop = el(
    'div',
    {
      className: 'modal-backdrop',
      onClick: (e) => {
        if (e.target === backdrop) closeModal();
      },
    },
    card,
  );
  root.replaceChildren(backdrop);
  const focusable = card.querySelector('input, textarea, select, button.btn-primary');
  focusable?.focus();
}

function confirmAction({ title, message, confirmLabel = 'Confirm', danger = false, onConfirm }) {
  const btn = el(
    'button',
    {
      type: 'button',
      className: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
      onClick: async () => {
        btn.disabled = true;
        try {
          await onConfirm();
          closeModal();
        } catch (err) {
          btn.disabled = false;
          showToast(err.message, true);
        }
      },
    },
    confirmLabel,
  );
  showModal({
    title,
    body: el('p', { style: 'margin:0;color:var(--text-secondary);' }, message),
    actions: [
      el('button', { type: 'button', className: 'btn btn-secondary', onClick: closeModal }, 'Cancel'),
      btn,
    ],
  });
}

function openCreateProjectModal() {
  const nameInput = el('input', {
    id: 'new-project-name',
    className: 'input',
    type: 'text',
    placeholder: 'e.g., LocalBiz Hub',
    maxLength: 120,
  });
  const ideaInput = el('textarea', {
    id: 'new-project-idea',
    className: 'textarea',
    placeholder: 'Describe your product idea in plain language...',
    required: true,
  });
  const platformSelect = el(
    'select',
    { id: 'new-project-platform', className: 'select' },
    el('option', { value: 'Web' }, 'Web'),
    el('option', { value: 'Mobile' }, 'Mobile'),
    el('option', { value: 'Both' }, 'Both'),
  );
  const experienceSelect = el(
    'select',
    { id: 'new-project-experience', className: 'select' },
    el('option', { value: 'Vibe-coder (No/Low Code)' }, 'Vibe-coder (No/Low Code)'),
    el('option', { value: 'In Between', selected: true }, 'In Between'),
    el('option', { value: 'Developer' }, 'Developer'),
  );
  const errorBox = el('div', { className: 'notice notice-error', hidden: true });
  const submitBtn = el('button', { type: 'submit', className: 'btn btn-primary' }, 'Create Project');

  const form = el(
    'form',
    {
      onSubmit: async (e) => {
        e.preventDefault();
        errorBox.hidden = true;
        const rawIdea = ideaInput.value.trim();
        if (!rawIdea) {
          errorBox.textContent = 'Please enter a short description of your product idea.';
          errorBox.hidden = false;
          ideaInput.focus();
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating...';
        try {
          const data = await apiRequest('/api/projects', {
            method: 'POST',
            body: JSON.stringify({
              name: nameInput.value.trim(),
              idea: {
                rawIdea,
                platform: platformSelect.value,
                experience: experienceSelect.value,
              },
            }),
          });
          closeModal();
          await refreshOverview();
          showToast(`Created "${data.project.name}".`);
          navigate(`/projects/${data.project.id}/idea`);
        } catch (err) {
          errorBox.textContent = err.message;
          errorBox.hidden = false;
          submitBtn.disabled = false;
          submitBtn.textContent = 'Create Project';
        }
      },
    },
    errorBox,
    el(
      'div',
      { className: 'form-grid' },
      el(
        'div',
        { className: 'form-field form-field-full' },
        el('label', { className: 'form-label', for: 'new-project-name' }, 'Project name (optional)'),
        nameInput,
      ),
      el(
        'div',
        { className: 'form-field form-field-full' },
        el('label', { className: 'form-label', for: 'new-project-idea' }, 'Product idea'),
        ideaInput,
        el('span', { className: 'form-hint' }, 'You can add target audience, constraints, and more details in Idea Lab.'),
      ),
      el(
        'div',
        { className: 'form-field' },
        el('label', { className: 'form-label', for: 'new-project-platform' }, 'Platform'),
        platformSelect,
      ),
      el(
        'div',
        { className: 'form-field' },
        el('label', { className: 'form-label', for: 'new-project-experience' }, 'Technical experience'),
        experienceSelect,
      ),
    ),
    el(
      'div',
      { className: 'modal-actions' },
      el('button', { type: 'button', className: 'btn btn-secondary', onClick: closeModal }, 'Cancel'),
      submitBtn,
    ),
  );

  showModal({ title: 'Create New Project', body: form });
}

function parseHash() {
  const hash = (window.location.hash || '#/').slice(1);
  if (!hash || hash === '/') return { view: 'dashboard', projectId: null, tab: 'overview' };
  if (hash === '/templates') return { view: 'templates', projectId: null, tab: 'overview' };
  const m = /^\/projects\/([^/]+)(?:\/([^/]+))?$/.exec(hash);
  if (m) {
    const validTabs = new Set(WORKSPACE_TABS.map((t) => t.id));
    const tab = validTabs.has(m[2]) ? m[2] : 'overview';
    return { view: 'project', projectId: decodeURIComponent(m[1]), tab };
  }
  return { view: 'dashboard', projectId: null, tab: 'overview' };
}

function navigate(path) {
  closeMobileSidebar();
  if (window.location.hash === `#${path}`) {
    handleRouteChange();
  } else {
    window.location.hash = path;
  }
}

async function refreshStatus() {
  try {
    state.status = await apiRequest('/api/status');
  } catch {
    state.status = { aiConfigured: false, model: 'gemini-4-hydrogen', cliAvailable: false, cliVersion: null };
  }
}

async function refreshOverview() {
  const data = await apiRequest('/api/projects');
  state.projects = data.projects || [];
  state.recentDocuments = data.recentDocuments || [];
  state.stats = data.stats || { projectCount: 0, completedDocs: 0, totalTasks: 0, completedTasks: 0 };
}

async function loadProject(id) {
  const data = await apiRequest(`/api/projects/${encodeURIComponent(id)}`);
  state.activeProject = data.project;
}

function renderSidebar() {
  const nav = document.getElementById('sidebar-nav');
  if (!nav) return;

  const isDash = state.route.view === 'dashboard';
  const isTpl = state.route.view === 'templates';

  const children = [
    el(
      'a',
      { href: '#/', className: `nav-link${isDash ? ' active' : ''}`, onClick: closeMobileSidebar },
      createIcon('home', 16),
      el('span', { className: 'nav-link-text' }, 'Dashboard'),
    ),
    el(
      'a',
      { href: '#/templates', className: `nav-link${isTpl ? ' active' : ''}`, onClick: closeMobileSidebar },
      createIcon('book', 16),
      el('span', { className: 'nav-link-text' }, 'Templates & CLI'),
    ),
  ];

  if (state.route.view === 'project' && state.activeProject) {
    children.push(el('div', { className: 'nav-section-label' }, state.activeProject.name));
    for (const tab of WORKSPACE_TABS) {
      const active = state.route.tab === tab.id;
      children.push(
        el(
          'a',
          {
            href: `#/projects/${encodeURIComponent(state.activeProject.id)}/${tab.id}`,
            className: `nav-link${active ? ' active' : ''}`,
            onClick: closeMobileSidebar,
          },
          createIcon(tab.icon, 16),
          el('span', { className: 'nav-link-text' }, tab.label),
        ),
      );
    }
  }

  if (state.projects.length > 0) {
    children.push(el('div', { className: 'nav-section-label' }, 'Projects'));
    for (const p of state.projects.slice(0, 8)) {
      const active = state.route.view === 'project' && state.route.projectId === p.id && state.route.tab === 'overview';
      children.push(
        el(
          'a',
          {
            href: `#/projects/${encodeURIComponent(p.id)}/overview`,
            className: `nav-link${active ? ' active' : ''}`,
            onClick: closeMobileSidebar,
          },
          createIcon('folder', 15),
          el('span', { className: 'nav-link-text' }, p.name),
        ),
      );
    }
  }

  nav.replaceChildren(...children);
}

function renderTopbar() {
  const crumbs = document.getElementById('breadcrumbs');
  const actions = document.getElementById('topbar-actions');
  if (!crumbs || !actions) return;

  if (state.route.view === 'dashboard') {
    crumbs.replaceChildren(el('span', { className: 'crumb-current' }, 'Dashboard'));
    actions.replaceChildren(
      el('button', { type: 'button', className: 'btn btn-primary', onClick: openCreateProjectModal }, createIcon('plus', 15), 'New Project'),
    );
  } else if (state.route.view === 'templates') {
    crumbs.replaceChildren(
      el('a', { href: '#/' }, 'Workspace'),
      el('span', { 'aria-hidden': 'true' }, '/'),
      el('span', { className: 'crumb-current' }, 'Templates & CLI'),
    );
    actions.replaceChildren(
      el('button', { type: 'button', className: 'btn btn-primary', onClick: openCreateProjectModal }, createIcon('plus', 15), 'New Project'),
    );
  } else if (state.route.view === 'project' && state.activeProject) {
    const tabMeta = WORKSPACE_TABS.find((t) => t.id === state.route.tab) || WORKSPACE_TABS[0];
    crumbs.replaceChildren(
      el('a', { href: '#/' }, 'Projects'),
      el('span', { 'aria-hidden': 'true' }, '/'),
      el('a', { href: `#/projects/${encodeURIComponent(state.activeProject.id)}/overview` }, state.activeProject.name),
      el('span', { 'aria-hidden': 'true' }, '/'),
      el('span', { className: 'crumb-current' }, tabMeta.label),
    );
    actions.replaceChildren(
      el(
        'a',
        {
          href: `/api/projects/${encodeURIComponent(state.activeProject.id)}/export?format=zip`,
          className: 'btn btn-secondary',
          download: '',
        },
        createIcon('download', 15),
        'Export ZIP',
      ),
    );
  }
}

function getNextStepTab(projectSummary) {
  const s = projectSummary.progress?.stages || {};
  if (!s.brief) return 'idea';
  if (!s.research) return 'research';
  if (!s.prd) return 'prd';
  if (!s.architecture) return 'architecture';
  if (!s.tasks) return 'roadmap';
  return 'roadmap';
}

function renderAiConfigNotice() {
  if (state.status.aiConfigured) return null;
  return el(
    'div',
    { className: 'notice notice-warning' },
    el('strong', {}, 'Gemini generation requires server configuration. '),
    'You can create projects, edit every document, manage tasks, and export bundles right now. To enable AI generation, configure ',
    el('code', { className: 'mono' }, 'GEMINI_API_KEY'),
    ' in the server environment (for example, Settings > Secrets) and restart the server.',
  );
}

function renderDashboard() {
  const main = document.getElementById('main-content');
  const nextProject = state.projects.find((p) => p.progress.stagePercent < 100) || state.projects[0] || null;

  const header = el(
    'div',
    { className: 'page-header' },
    el(
      'div',
      {},
      el('h1', { className: 'page-title' }, 'Build your next product'),
      el('p', { className: 'page-subtitle' }, 'Turn a plain-language idea into a product brief, research notes, PRD, technical architecture, and phased development roadmap.'),
    ),
    nextProject
      ? el(
          'div',
          { style: 'display:flex;gap:10px;flex-wrap:wrap;' },
          el(
            'a',
            { href: `#/projects/${encodeURIComponent(nextProject.id)}/${getNextStepTab(nextProject)}`, className: 'btn btn-secondary' },
            'Continue ',
            nextProject.name,
            createIcon('arrowRight', 14),
          ),
        )
      : null,
  );

  const kpis = el(
    'div',
    { className: 'kpi-grid' },
    el(
      'div',
      { className: 'kpi-cell' },
      el('div', { className: 'kpi-label' }, 'Active projects'),
      el('div', { className: 'kpi-value tabular' }, String(state.stats.projectCount)),
      el('div', { className: 'kpi-meta' }, 'Saved in local workspace'),
    ),
    el(
      'div',
      { className: 'kpi-cell' },
      el('div', { className: 'kpi-label' }, 'Documents created'),
      el('div', { className: 'kpi-value tabular' }, String(state.stats.completedDocs)),
      el('div', { className: 'kpi-meta' }, 'Briefs, research, PRDs & specs'),
    ),
    el(
      'div',
      { className: 'kpi-cell' },
      el('div', { className: 'kpi-label' }, 'Tasks completed'),
      el('div', { className: 'kpi-value tabular' }, `${state.stats.completedTasks} / ${state.stats.totalTasks}`),
      el('div', { className: 'kpi-meta' }, 'Tracked across all roadmaps'),
    ),
    el(
      'div',
      { className: 'kpi-cell' },
      el('div', { className: 'kpi-label' }, 'AI model'),
      el('div', { className: 'kpi-value mono', style: 'font-size:15px;padding-top:6px;' }, state.status.model),
      el('div', { className: 'kpi-meta' }, state.status.aiConfigured ? 'Server key detected' : 'Not configured'),
    ),
  );

  let projectsCard;
  if (state.projects.length === 0) {
    projectsCard = el(
      'div',
      { className: 'surface empty-state' },
      el('h3', {}, 'No projects yet'),
      el('p', {}, 'Start with a raw software idea. AI Product Factory guides you through product definition, market research hypotheses, a structured PRD, technical architecture, and a build roadmap.'),
      el('button', { type: 'button', className: 'btn btn-primary', onClick: openCreateProjectModal }, createIcon('plus', 15), 'Create your first project'),
    );
  } else {
    projectsCard = el(
      'div',
      { className: 'surface surface-flush' },
      state.projects.map((p) =>
        el(
          'div',
          { className: 'project-row' },
          el(
            'div',
            { style: 'min-width:0;' },
            el('h3', { className: 'project-row-title' }, el('a', { href: `#/projects/${encodeURIComponent(p.id)}/overview` }, p.name)),
            el(
              'div',
              { className: 'meta-line' },
              el('span', {}, STATUS_LABELS[p.status] || p.status),
              el('span', { 'aria-hidden': 'true' }, '·'),
              el('span', {}, p.platform),
              p.industry ? el('span', { 'aria-hidden': 'true' }, '·') : null,
              p.industry ? el('span', {}, p.industry) : null,
              el('span', { 'aria-hidden': 'true' }, '·'),
              el('span', { className: 'tabular' }, `Updated ${formatRelative(p.updatedAt)}`),
            ),
            el(
              'div',
              { className: 'progress-inline' },
              el('div', { className: 'progress-track' }, el('div', { className: 'progress-fill', style: `width:${p.progress.stagePercent}%` })),
              el('span', { className: 'progress-label' }, `${p.progress.completedStages}/${p.progress.totalStages} stages`),
            ),
          ),
          el(
            'div',
            { style: 'display:flex;gap:8px;flex-wrap:wrap;' },
            el(
              'a',
              { href: `#/projects/${encodeURIComponent(p.id)}/${getNextStepTab(p)}`, className: 'btn btn-secondary' },
              'Continue',
            ),
          ),
        ),
      ),
    );
  }

  let recentDocsCard;
  if (state.recentDocuments.length === 0) {
    recentDocsCard = el(
      'div',
      { className: 'surface empty-state-compact' },
      el('strong', {}, 'No documents yet'),
      el('p', {}, 'Generated and saved Product Briefs, Research Notes, PRDs, and Technical Architectures will appear here.'),
    );
  } else {
    recentDocsCard = el(
      'div',
      { className: 'surface surface-flush' },
      state.recentDocuments.map((doc) =>
        el(
          'div',
          { className: 'simple-list-item' },
          el(
            'div',
            { style: 'min-width:0;' },
            el(
              'a',
              {
                href: `#/projects/${encodeURIComponent(doc.projectId)}/${doc.docType === 'brief' ? 'idea' : doc.docType}`,
                className: 'simple-list-title',
              },
              `${doc.label} — ${doc.projectName}`,
            ),
            el(
              'div',
              { className: 'meta-line tabular' },
              el('span', {}, `v${doc.version}`),
              el('span', { 'aria-hidden': 'true' }, '·'),
              el('span', {}, doc.source === 'ai' ? 'Gemini' : 'Manual'),
              el('span', { 'aria-hidden': 'true' }, '·'),
              el('span', {}, formatRelative(doc.updatedAt)),
            ),
          ),
        ),
      ),
    );
  }

  const quickActions = el(
    'div',
    { className: 'surface section-block' },
    el('h2', { className: 'section-title', style: 'margin-bottom:10px;' }, 'Workflow & Repository Resources'),
    el(
      'div',
      { style: 'display:flex;flex-wrap:wrap;gap:10px;' },
      el('button', { type: 'button', className: 'btn btn-secondary', onClick: openCreateProjectModal }, 'Start from an idea'),
      el('a', { href: '#/templates', className: 'btn btn-secondary' }, 'Browse 4 prompt templates'),
      el('a', { href: '/examples/first-project/', className: 'btn btn-secondary' }, 'Open Reading List example'),
      el('a', { href: '/repo', className: 'btn btn-secondary' }, 'Repository file browser'),
    ),
  );

  main.replaceChildren(
    header,
    renderAiConfigNotice(),
    kpis,
    el(
      'div',
      { className: 'dashboard-grid' },
      el(
        'section',
        {},
        el('div', { className: 'section-header' }, el('h2', { className: 'section-title' }, 'Projects')),
        projectsCard,
      ),
      el(
        'section',
        {},
        el('div', { className: 'section-header' }, el('h2', { className: 'section-title' }, 'Recent documents')),
        recentDocsCard,
      ),
    ),
    quickActions,
  );
}

async function renderTemplatesView() {
  const main = document.getElementById('main-content');
  main.replaceChildren(el('div', { className: 'loading-skeleton' }, 'Loading repository templates...'));

  if (!state.templatesData) {
    try {
      state.templatesData = await apiRequest('/api/repo/templates');
    } catch (err) {
      main.replaceChildren(el('div', { className: 'notice notice-error' }, err.message));
      return;
    }
  }

  const data = state.templatesData;

  const promptGrid = el(
    'div',
    { className: 'stage-grid', style: 'grid-template-columns:repeat(2,minmax(0,1fr));' },
    (data.prompts || []).map((p) =>
      el(
        'div',
        { className: 'stage-card' },
        el(
          'div',
          {},
          el('div', { className: 'meta-line', style: 'margin-top:0;margin-bottom:4px;' }, p.stage),
          el('h3', { className: 'stage-name' }, p.title),
          el('p', { className: 'stage-desc', style: 'margin-top:6px;' }, p.summary),
        ),
        el(
          'div',
          { style: 'display:flex;gap:10px;align-items:center;' },
          el('a', { href: `/view?file=${encodeURIComponent(p.file)}`, className: 'btn btn-secondary' }, 'Read prompt'),
          el('a', { href: `/raw/${encodeURIComponent(p.file)}`, className: 'btn-text-sm' }, 'Raw'),
        ),
      ),
    ),
  );

  const cliCard = el(
    'div',
    { className: 'surface section-block' },
    el('h2', { className: 'section-title', style: 'margin-bottom:8px;' }, 'vibeworkflow CLI'),
    el('p', { style: 'margin:0 0 12px;color:var(--text-secondary);' }, 'Exported ZIP archives from AI Product Factory include ', el('code', { className: 'mono' }, 'vibe.project.json'), ', PRD metadata, and Tech Design metadata compatible with ', el('code', { className: 'mono' }, 'npx vibeworkflow doctor'), '.'),
    el('div', { className: 'code-block' }, el('pre', {}, el('code', {}, data.cliHelp || ''))),
  );

  const fileSection = (title, files) =>
    el(
      'section',
      { className: 'section-block' },
      el('h2', { className: 'section-title', style: 'margin-bottom:10px;' }, title),
      el(
        'div',
        { className: 'surface surface-flush' },
        (files || []).map((rel) =>
          el(
            'div',
            { className: 'simple-list-item' },
            el('a', { href: `/view?file=${encodeURIComponent(rel)}`, className: 'mono', style: 'font-size:12.5px;word-break:break-all;' }, rel),
            el('a', { href: `/raw/${rel.split('/').map(encodeURIComponent).join('/')}`, className: 'btn-text-sm' }, 'Raw'),
          ),
        ),
      ),
    );

  main.replaceChildren(
    el(
      'div',
      { className: 'page-header' },
      el(
        'div',
        {},
        el('h1', { className: 'page-title' }, 'Prompt Templates & CLI'),
        el('p', { className: 'page-subtitle' }, 'AI Product Factory builds directly on the four original workflow prompts, document contract, and vibeworkflow CLI in this repository.'),
      ),
      el('a', { href: '/examples/first-project/', className: 'btn btn-secondary' }, 'Open Reading List example'),
    ),
    promptGrid,
    cliCard,
    fileSection('Documentation', data.docs),
    fileSection('Worked Examples', data.examples),
    fileSection('Project Templates', data.templates),
  );
}

// ---------- SSE / Generation Runner ----------
async function runGeneration(projectId, stage, { section = '', instructions = '', useSearch = true } = {}) {
  const key = `${projectId}:${stage}`;
  state.streaming[key] = { active: true, text: '', error: null };
  renderCurrentProjectTab();

  try {
    if (stage === 'tasks') {
      const data = await apiRequest(`/api/projects/${encodeURIComponent(projectId)}/generate/tasks`, {
        method: 'POST',
        body: JSON.stringify({ instructions }),
      });
      state.activeProject = data.project;
      delete state.streaming[key];
      await refreshOverview();
      showToast(`Generated ${data.tasks.length} development tasks.`);
      renderCurrentProjectTab();
      return;
    }

    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/generate/${stage}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ section, instructions, useSearch, stream: true }),
    });

    if (!res.ok) {
      let msg = `Generation failed (${res.status}).`;
      try {
        const errJson = await res.json();
        if (errJson?.error) msg = errJson.error;
      } catch {
        // ignore parse failure
      }
      throw new Error(msg);
    }

    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('text/event-stream') || !res.body) {
      const data = await res.json();
      state.activeProject = data.project;
      delete state.streaming[key];
      await refreshOverview();
      showToast('Generation complete and saved.');
      renderCurrentProjectTab();
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let streamError = null;
    let finalProject = null;

    const updateStreamDom = () => {
      const pre = document.getElementById(`stream-out-${stage}`);
      if (pre) {
        pre.textContent = state.streaming[key]?.text || '';
        pre.scrollTop = pre.scrollHeight;
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        const lines = block.split('\n');
        let eventName = 'message';
        let dataLine = '';
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        let payload;
        try {
          payload = JSON.parse(dataLine);
        } catch {
          continue;
        }
        if (eventName === 'delta' && payload.text) {
          state.streaming[key].text += payload.text;
          updateStreamDom();
        } else if (eventName === 'done' && payload.project) {
          finalProject = payload.project;
        } else if (eventName === 'error') {
          streamError = payload.error || 'Generation error.';
        }
      }
    }

    if (streamError) throw new Error(streamError);
    if (finalProject) {
      state.activeProject = finalProject;
      state.docMode[stage] = 'preview';
      await refreshOverview();
      showToast('Generated and saved new version.');
    }
    delete state.streaming[key];
    renderSidebar();
    renderCurrentProjectTab();
  } catch (err) {
    state.streaming[key] = { active: false, text: '', error: err.message };
    showToast(err.message, true);
    renderCurrentProjectTab();
  }
}

// ---------- Reusable Document Workspace ----------
function renderDocumentSection({
  project,
  docType,
  title,
  subtitle,
  generateLabel,
  emptyTitle,
  emptyDescription,
  showSearchToggle = false,
  metaCheck = null,
}) {
  const doc = project.documents[docType] || { content: '', version: 0, versions: [] };
  const mode = state.docMode[docType] || 'preview';
  const streamKey = `${project.id}:${docType}`;
  const streamState = state.streaming[streamKey];
  const hasContent = Boolean(doc.content && doc.content.trim());

  const container = el('div', { className: 'surface' });

  const searchToggle = showSearchToggle
    ? el(
        'label',
        { style: 'display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--text-secondary);cursor:pointer;' },
        el('input', { type: 'checkbox', id: `search-toggle-${docType}`, checked: true }),
        'Use Google Search grounding',
      )
    : null;

  const getUseSearch = () => {
    const cb = document.getElementById(`search-toggle-${docType}`);
    return cb ? cb.checked : true;
  };

  const triggerGenerate = (opts = {}) => {
    runGeneration(project.id, docType, {
      useSearch: getUseSearch(),
      ...opts,
    });
  };

  // Toolbar
  const modeSwitch = hasContent
    ? el(
        'div',
        { className: 'segmented', role: 'tablist', 'aria-label': `${title} view mode` },
        ['preview', 'edit', 'history'].map((m) =>
          el(
            'button',
            {
              type: 'button',
              className: `segmented-btn${mode === m ? ' active' : ''}`,
              onClick: () => {
                state.docMode[docType] = m;
                renderCurrentProjectTab();
              },
            },
            m === 'preview' ? 'Preview' : m === 'edit' ? 'Edit' : `History (${(doc.versions || []).length})`,
          ),
        ),
      )
    : el('div', { className: 'meta-line', style: 'margin:0;' }, 'Not created yet');

  const toolbar = el(
    'div',
    { className: 'doc-toolbar' },
    el(
      'div',
      { style: 'min-width:0;' },
      el('h2', { className: 'section-title' }, title),
      el(
        'div',
        { className: 'meta-line tabular' },
        el('span', {}, subtitle),
        hasContent ? el('span', { 'aria-hidden': 'true' }, '·') : null,
        hasContent ? el('span', {}, `v${doc.version || 1}`) : null,
        hasContent && doc.updatedAt ? el('span', { 'aria-hidden': 'true' }, '·') : null,
        hasContent && doc.updatedAt ? el('span', {}, `Saved ${formatRelative(doc.updatedAt)}`) : null,
        metaCheck ? el('span', { 'aria-hidden': 'true' }, '·') : null,
        metaCheck ? el('span', { style: metaCheck.ok ? 'color:var(--success);font-weight:600;' : 'color:var(--warning);' }, metaCheck.label) : null,
      ),
    ),
    el(
      'div',
      { className: 'doc-toolbar-group' },
      modeSwitch,
      searchToggle,
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary',
          disabled: Boolean(streamState?.active),
          onClick: () => {
            if (hasContent && doc.source === 'user') {
              confirmAction({
                title: `Regenerate ${title}?`,
                message: 'Your current manual edits will be saved in Version History before generating a new version.',
                confirmLabel: 'Regenerate',
                onConfirm: () => triggerGenerate(),
              });
            } else {
              triggerGenerate();
            }
          },
        },
        createIcon('refresh', 14),
        streamState?.active ? 'Generating...' : hasContent ? 'Regenerate' : generateLabel,
      ),
    ),
  );

  container.appendChild(toolbar);

  const aiNotice = renderAiConfigNotice();
  if (aiNotice) container.appendChild(aiNotice);

  if (streamState?.error) {
    container.appendChild(el('div', { className: 'notice notice-error' }, streamState.error));
  }

  if (streamState?.active) {
    container.appendChild(
      el(
        'div',
        { className: 'streaming-box' },
        el('div', { className: 'streaming-title' }, `Generating ${title} with Gemini (${state.status.model})...`),
        el('pre', { className: 'streaming-output', id: `stream-out-${docType}` }, streamState.text || 'Waiting for model output...'),
      ),
    );
  }

  // Grounding & sources banner for Research
  if (docType === 'research' && hasContent) {
    const grounded = Boolean(doc.grounded && Array.isArray(doc.sources) && doc.sources.length > 0);
    const notice = el(
      'div',
      { className: `notice ${grounded ? 'notice-success' : 'notice-warning'}` },
      el('strong', {}, grounded ? 'Externally grounded research' : 'AI-generated hypotheses (unverified)'),
      grounded
        ? ` — Google Search citations returned on ${formatDate(doc.generatedAt || doc.updatedAt)}. Review sources below alongside strategic hypotheses.`
        : ' — No external web sources were verified for this draft. Validate market claims, competitor gaps, and assumptions with real users before committing.',
      grounded
        ? el(
            'ul',
            { className: 'sources-list' },
            doc.sources.map((s) =>
              el(
                'li',
                {},
                createIcon('external', 13),
                el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title || s.url),
              ),
            ),
          )
        : null,
    );
    container.appendChild(notice);
  }

  // Section Revision Bar when document exists
  if (hasContent && mode === 'preview') {
    const headings = extractMarkdownHeadings(doc.content);
    const sectionSelect = el(
      'select',
      { className: 'select', 'aria-label': 'Section to revise' },
      el('option', { value: '' }, 'Entire document'),
      headings.map((h) => el('option', { value: h }, h)),
    );
    const instrInput = el('input', {
      type: 'text',
      className: 'input',
      placeholder: 'Optional revision note (e.g., "Simplify MVP scope for solo developer")',
    });
    const reviseBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary',
        disabled: Boolean(streamState?.active),
        onClick: () => {
          triggerGenerate({
            section: sectionSelect.value,
            instructions: instrInput.value.trim(),
          });
        },
      },
      'Apply revision',
    );
    container.appendChild(el('div', { className: 'revision-bar' }, sectionSelect, instrInput, reviseBtn));
  }

  // Body modes
  if (!hasContent && !streamState?.active) {
    container.appendChild(
      el(
        'div',
        { className: 'empty-state' },
        el('h3', {}, emptyTitle),
        el('p', {}, emptyDescription),
        el(
          'div',
          { style: 'display:flex;gap:10px;justify-content:center;flex-wrap:wrap;' },
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onClick: () => triggerGenerate() },
            generateLabel,
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary',
              onClick: () => {
                state.docMode[docType] = 'edit';
                state.activeProject.documents[docType] = { ...doc, content: `# ${title}\n\n` };
                renderCurrentProjectTab();
              },
            },
            'Write manually',
          ),
        ),
      ),
    );
    return container;
  }

  if (mode === 'edit') {
    const textarea = el('textarea', {
      className: 'textarea textarea-editor',
      value: doc.content || '',
      'aria-label': `${title} Markdown editor`,
    });
    const saveBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary',
        onClick: async () => {
          saveBtn.disabled = true;
          try {
            const data = await apiRequest(`/api/projects/${encodeURIComponent(project.id)}/documents/${docType}`, {
              method: 'PUT',
              body: JSON.stringify({ content: textarea.value, label: 'Manual edit' }),
            });
            state.activeProject = data.project;
            state.docMode[docType] = 'preview';
            await refreshOverview();
            showToast(`Saved ${title} (v${data.project.documents[docType].version}).`);
            renderCurrentProjectTab();
          } catch (err) {
            saveBtn.disabled = false;
            showToast(err.message, true);
          }
        },
      },
      'Save changes',
    );
    container.appendChild(textarea);
    container.appendChild(
      el(
        'div',
        { className: 'form-actions' },
        saveBtn,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary',
            onClick: () => {
              state.docMode[docType] = 'preview';
              renderCurrentProjectTab();
            },
          },
          'Cancel',
        ),
      ),
    );
    return container;
  }

  if (mode === 'history') {
    const versions = Array.isArray(doc.versions) ? doc.versions : [];
    if (versions.length === 0) {
      container.appendChild(
        el('div', { className: 'empty-state-compact' }, el('strong', {}, 'No previous versions yet'), el('p', {}, 'Each time you regenerate or save edits, the previous version is preserved here.')),
      );
      return container;
    }
    container.appendChild(
      el(
        'ul',
        { className: 'version-list' },
        versions.map((v) =>
          el(
            'li',
            { className: 'version-item' },
            el(
              'div',
              {},
              el('strong', { className: 'tabular' }, `Version ${v.version}`),
              el('div', { className: 'meta-line tabular' }, el('span', {}, v.label || v.source), el('span', { 'aria-hidden': 'true' }, '·'), el('span', {}, formatDate(v.savedAt))),
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary',
                onClick: async () => {
                  try {
                    const data = await apiRequest(`/api/projects/${encodeURIComponent(project.id)}/documents/${docType}/restore`, {
                      method: 'POST',
                      body: JSON.stringify({ version: v.version }),
                    });
                    state.activeProject = data.project;
                    state.docMode[docType] = 'preview';
                    showToast(`Restored version ${v.version}.`);
                    renderCurrentProjectTab();
                  } catch (err) {
                    showToast(err.message, true);
                  }
                },
              },
              'Restore version',
            ),
          ),
        ),
      ),
    );
    return container;
  }

  // Preview mode
  const prose = renderMarkdownToElement(doc.content, {
    onRegenerateSection: (headingText) => {
      confirmAction({
        title: `Revise "${headingText}"?`,
        message: 'Gemini will regenerate this section while preserving the rest of the document. Your current version stays in History.',
        confirmLabel: 'Revise section',
        onConfirm: () => triggerGenerate({ section: headingText }),
      });
    },
  });
  container.appendChild(prose);
  return container;
}

// ---------- Project Workspace Tabs ----------
function renderOverviewTab(project) {
  const p = project.progress;
  const stages = [
    { id: 'idea', title: '01. Idea Lab', desc: 'Raw concept, audience, platform, and constraints.', done: p.stages.idea },
    { id: 'idea', title: '02. Product Brief', desc: '12-section structured product overview and MVP cut.', done: p.stages.brief },
    { id: 'research', title: '03. Research', desc: 'Market hypotheses, competitor questions, and validation.', done: p.stages.research },
    { id: 'prd', title: '04. PRD', desc: 'Developer-ready requirements and vibeworkflow metadata.', done: p.stages.prd },
    { id: 'architecture', title: '05. Architecture', desc: 'Stack decisions, schema, API design, and diagram.', done: p.stages.architecture },
    { id: 'roadmap', title: '06. Build Roadmap', desc: `${p.taskCounts.completed}/${p.taskCounts.total} tasks completed.`, done: p.stages.tasks },
  ];

  const renameInput = el('input', { className: 'input', value: project.name, style: 'max-width:300px;' });
  const saveNameBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary',
      onClick: async () => {
        const next = renameInput.value.trim();
        if (!next) return;
        try {
          const data = await apiRequest(`/api/projects/${encodeURIComponent(project.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ name: next }),
          });
          state.activeProject = data.project;
          await refreshOverview();
          renderSidebar();
          renderTopbar();
          showToast('Project name updated.');
        } catch (err) {
          showToast(err.message, true);
        }
      },
    },
    'Save name',
  );

  const activityItems = (project.activity || []).slice(0, 10);

  return el(
    'div',
    {},
    el(
      'div',
      { className: 'kpi-grid' },
      el('div', { className: 'kpi-cell' }, el('div', { className: 'kpi-label' }, 'Workflow progress'), el('div', { className: 'kpi-value tabular' }, `${p.stagePercent}%`), el('div', { className: 'kpi-meta tabular' }, `${p.completedStages} of ${p.totalStages} stages ready`)),
      el('div', { className: 'kpi-cell' }, el('div', { className: 'kpi-label' }, 'Roadmap tasks'), el('div', { className: 'kpi-value tabular' }, `${p.taskCounts.completed} / ${p.taskCounts.total}`), el('div', { className: 'kpi-meta tabular' }, `${p.taskCounts.inProgress} in progress · ${p.taskCounts.blocked} blocked`)),
      el('div', { className: 'kpi-cell' }, el('div', { className: 'kpi-label' }, 'Saved decisions'), el('div', { className: 'kpi-value tabular' }, String((project.decisions || []).length)), el('div', { className: 'kpi-meta' }, 'Included in AI context')),
      el('div', { className: 'kpi-cell' }, el('div', { className: 'kpi-label' }, 'Status'), el('div', { className: 'kpi-value', style: 'font-size:18px;padding-top:4px;' }, STATUS_LABELS[project.status] || project.status), el('div', { className: 'kpi-meta' }, `${project.idea?.platform || 'Web'} · ${project.idea?.experience || 'In Between'}`)),
    ),
    el(
      'section',
      {},
      el('div', { className: 'section-header' }, el('h2', { className: 'section-title' }, 'Build Pipeline')),
      el(
        'div',
        { className: 'stage-grid' },
        stages.map((s) =>
          el(
            'div',
            { className: 'stage-card' },
            el(
              'div',
              {},
              el('div', { className: 'stage-card-header' }, el('h3', { className: 'stage-name' }, s.title), el('span', { className: `stage-state${s.done ? ' done' : ''}` }, s.done ? 'Ready' : 'Pending')),
              el('p', { className: 'stage-desc', style: 'margin-top:6px;' }, s.desc),
            ),
            el('a', { href: `#/projects/${encodeURIComponent(project.id)}/${s.id}`, className: 'btn-text-sm', style: 'align-self:flex-start;padding-left:0;' }, s.done ? 'Open section →' : 'Start section →'),
          ),
        ),
      ),
    ),
    el(
      'div',
      { className: 'dashboard-grid section-block' },
      el(
        'section',
        { className: 'surface surface-flush' },
        el('div', { style: 'padding:16px 20px;border-bottom:1px solid var(--border);' }, el('h2', { className: 'section-title' }, 'Recent Activity')),
        activityItems.length === 0
          ? el('div', { className: 'empty-state-compact' }, el('p', {}, 'No activity recorded yet.'))
          : activityItems.map((a) =>
              el(
                'div',
                { className: 'simple-list-item' },
                el('span', { className: 'simple-list-title' }, a.summary),
                el('span', { className: 'meta-line tabular', style: 'margin:0;white-space:nowrap;' }, formatRelative(a.createdAt)),
              ),
            ),
      ),
      el(
        'section',
        { className: 'surface' },
        el('h2', { className: 'section-title', style: 'margin-bottom:10px;' }, 'Project Settings'),
        el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Project name'), el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' }, renameInput, saveNameBtn)),
        el(
          'div',
          { style: 'margin-top:20px;padding-top:16px;border-top:1px solid var(--border);' },
          el('p', { style: 'margin:0 0 10px;font-size:13px;color:var(--text-secondary);' }, 'Export this project as a vibeworkflow-compatible ZIP bundle, Markdown file, or JSON.'),
          el(
            'div',
            { style: 'display:flex;gap:8px;flex-wrap:wrap;' },
            el('a', { href: `#/projects/${encodeURIComponent(project.id)}/memory`, className: 'btn btn-secondary' }, 'Memory & Export'),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-danger',
                onClick: () =>
                  confirmAction({
                    title: `Delete "${project.name}"?`,
                    message: 'This permanently deletes the project, all document versions, decisions, and roadmap tasks from local storage.',
                    confirmLabel: 'Delete project',
                    danger: true,
                    onConfirm: async () => {
                      await apiRequest(`/api/projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' });
                      state.activeProject = null;
                      await refreshOverview();
                      showToast(`Deleted "${project.name}".`);
                      navigate('/');
                    },
                  }),
              },
              createIcon('trash', 14),
              'Delete project',
            ),
          ),
        ),
      ),
    ),
  );
}

function renderIdeaTab(project) {
  const idea = project.idea || {};
  const rawIdea = el('textarea', { className: 'textarea textarea-lg', value: idea.rawIdea || '', placeholder: 'Example: I want to build a platform where small businesses can manage customers, invoices, and appointments in one place.' });
  const nameField = el('input', { className: 'input', value: project.name || '', placeholder: 'Project name' });
  const problem = el('input', { className: 'input', value: idea.problem || '', placeholder: 'What core problem does this solve?' });
  const targetAudience = el('input', { className: 'input', value: idea.targetAudience || '', placeholder: 'Who will use it first?' });
  const industry = el('input', { className: 'input', value: idea.industry || '', placeholder: 'e.g., Field Services, SaaS, Education' });
  const platform = el(
    'select',
    { className: 'select' },
    ['Web', 'Mobile', 'Both'].map((v) => el('option', { value: v, selected: (idea.platform || 'Web') === v }, v)),
  );
  const budget = el('input', { className: 'input', value: idea.budget || '', placeholder: 'e.g., Free tier only, $20/mo, Bootstrapped' });
  const experience = el(
    'select',
    { className: 'select' },
    ['Vibe-coder (No/Low Code)', 'In Between', 'Developer'].map((v) => el('option', { value: v, selected: (idea.experience || 'In Between') === v }, v)),
  );
  const requirements = el('textarea', { className: 'textarea', value: idea.requirements || '', placeholder: 'Optional constraints, compliance needs, integrations, or timeline goals.' });

  const saveIdeaPayload = () => ({
    name: nameField.value.trim() || project.name,
    idea: {
      rawIdea: rawIdea.value.trim(),
      problem: problem.value.trim(),
      targetAudience: targetAudience.value.trim(),
      industry: industry.value.trim(),
      platform: platform.value,
      budget: budget.value.trim(),
      experience: experience.value,
      requirements: requirements.value.trim(),
    },
  });

  const saveBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary',
      onClick: async () => {
        saveBtn.disabled = true;
        try {
          const data = await apiRequest(`/api/projects/${encodeURIComponent(project.id)}`, {
            method: 'PATCH',
            body: JSON.stringify(saveIdeaPayload()),
          });
          state.activeProject = data.project;
          await refreshOverview();
          renderSidebar();
          renderTopbar();
          showToast('Saved idea details.');
        } catch (err) {
          showToast(err.message, true);
        } finally {
          saveBtn.disabled = false;
        }
      },
    },
    'Save idea',
  );

  const genBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-primary',
      disabled: Boolean(state.streaming[`${project.id}:brief`]?.active),
      onClick: async () => {
        const payload = saveIdeaPayload();
        if (!payload.idea.rawIdea) {
          showToast('Enter your product idea before generating a Product Brief.', true);
          rawIdea.focus();
          return;
        }
        try {
          const data = await apiRequest(`/api/projects/${encodeURIComponent(project.id)}`, {
            method: 'PATCH',
            body: JSON.stringify(payload),
          });
          state.activeProject = data.project;
          await runGeneration(project.id, 'brief');
        } catch (err) {
          showToast(err.message, true);
        }
      },
    },
    'Generate Product Brief',
  );

  const ideaForm = el(
    'section',
    { className: 'surface', style: 'margin-bottom:24px;' },
    el('h2', { className: 'section-title', style: 'margin-bottom:4px;' }, 'Idea Lab'),
    el('p', { style: 'margin:0 0 18px;color:var(--text-secondary);font-size:13.5px;' }, 'Describe your idea in plain language. Every optional field refines future AI briefs, research, PRDs, and technical recommendations.'),
    el(
      'div',
      { className: 'form-grid' },
      el('div', { className: 'form-field form-field-full' }, el('label', { className: 'form-label' }, 'Raw product idea'), rawIdea),
      el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Project name (optional)'), nameField),
      el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Industry (optional)'), industry),
      el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Problem solved (optional)'), problem),
      el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Target audience (optional)'), targetAudience),
      el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Platform preference'), platform),
      el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Technical experience'), experience),
      el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Budget range (optional)'), budget),
      el('div', { className: 'form-field form-field-full' }, el('label', { className: 'form-label' }, 'Additional requirements (optional)'), requirements),
    ),
    el('div', { className: 'form-actions' }, genBtn, saveBtn),
  );

  const briefSection = renderDocumentSection({
    project,
    docType: 'brief',
    title: 'Product Brief',
    subtitle: '12-section structured overview',
    generateLabel: 'Generate Product Brief',
    emptyTitle: 'Ready to structure your idea',
    emptyDescription: 'Click Generate Product Brief above to turn your raw idea into personas, core value proposition, MVP scope, challenges, and recommended next steps.',
  });

  return el('div', {}, ideaForm, briefSection);
}

function renderRoadmapTab(project) {
  const tasks = Array.isArray(project.tasks) ? project.tasks : [];
  const streamState = state.streaming[`${project.id}:tasks`];
  const p = project.progress;

  const openAddTaskModal = (existing = null) => {
    const title = el('input', { className: 'input', value: existing?.title || '', required: true, placeholder: 'e.g., Implement project export endpoint' });
    const desc = el('textarea', { className: 'textarea', value: existing?.description || '', placeholder: 'What needs to be built?' });
    const phase = el(
      'select',
      { className: 'select' },
      TASK_PHASES.map((ph) => el('option', { value: ph, selected: (existing?.phase || TASK_PHASES[0]) === ph }, ph)),
    );
    const priority = el(
      'select',
      { className: 'select' },
      ['P0', 'P1', 'P2'].map((pr) => el('option', { value: pr, selected: (existing?.priority || 'P1') === pr }, pr)),
    );
    const complexity = el(
      'select',
      { className: 'select' },
      ['XS', 'S', 'M', 'L', 'XL'].map((cx) => el('option', { value: cx, selected: (existing?.complexity || 'M') === cx }, cx)),
    );
    const status = el(
      'select',
      { className: 'select' },
      TASK_STATUSES.map((st) => el('option', { value: st, selected: (existing?.status || 'Not Started') === st }, st)),
    );
    const deps = el('input', { className: 'input', value: (existing?.dependencies || []).join(', '), placeholder: 'Comma-separated task titles' });
    const criteria = el('textarea', { className: 'textarea', value: (existing?.acceptanceCriteria || []).join('\n'), placeholder: 'One acceptance criterion per line' });
    const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary' }, existing ? 'Save task' : 'Add task');

    const form = el(
      'form',
      {
        onSubmit: async (e) => {
          e.preventDefault();
          if (!title.value.trim()) return;
          saveBtn.disabled = true;
          try {
            const payload = {
              title: title.value.trim(),
              description: desc.value.trim(),
              phase: phase.value,
              priority: priority.value,
              complexity: complexity.value,
              status: status.value,
              dependencies: deps.value,
              acceptanceCriteria: criteria.value,
            };
            const data = existing
              ? await apiRequest(`/api/projects/${encodeURIComponent(project.id)}/tasks/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body: JSON.stringify(payload) })
              : await apiRequest(`/api/projects/${encodeURIComponent(project.id)}/tasks`, { method: 'POST', body: JSON.stringify(payload) });
            state.activeProject = data.project;
            await refreshOverview();
            closeModal();
            showToast(existing ? 'Task updated.' : 'Task added.');
            renderCurrentProjectTab();
          } catch (err) {
            saveBtn.disabled = false;
            showToast(err.message, true);
          }
        },
      },
      el(
        'div',
        { className: 'form-grid' },
        el('div', { className: 'form-field form-field-full' }, el('label', { className: 'form-label' }, 'Task title'), title),
        el('div', { className: 'form-field form-field-full' }, el('label', { className: 'form-label' }, 'Description'), desc),
        el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Phase'), phase),
        el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Status'), status),
        el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Priority'), priority),
        el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Complexity'), complexity),
        el('div', { className: 'form-field form-field-full' }, el('label', { className: 'form-label' }, 'Dependencies'), deps),
        el('div', { className: 'form-field form-field-full' }, el('label', { className: 'form-label' }, 'Acceptance criteria'), criteria),
      ),
      el('div', { className: 'modal-actions' }, el('button', { type: 'button', className: 'btn btn-secondary', onClick: closeModal }, 'Cancel'), saveBtn),
    );
    showModal({ title: existing ? 'Edit Task' : 'Add Development Task', body: form });
  };

  const statusCounts = el(
    'div',
    { className: 'kpi-grid' },
    el('div', { className: 'kpi-cell' }, el('div', { className: 'kpi-label' }, 'Completed'), el('div', { className: 'kpi-value tabular status-completed' }, String(p.taskCounts.completed)), el('div', { className: 'kpi-meta tabular' }, `${p.taskPercent}% of roadmap`)),
    el('div', { className: 'kpi-cell' }, el('div', { className: 'kpi-label' }, 'In progress'), el('div', { className: 'kpi-value tabular status-in-progress' }, String(p.taskCounts.inProgress))),
    el('div', { className: 'kpi-cell' }, el('div', { className: 'kpi-label' }, 'Not started'), el('div', { className: 'kpi-value tabular status-not-started' }, String(p.taskCounts.notStarted))),
    el('div', { className: 'kpi-cell' }, el('div', { className: 'kpi-label' }, 'Blocked'), el('div', { className: 'kpi-value tabular status-blocked' }, String(p.taskCounts.blocked))),
  );

  const header = el(
    'div',
    { className: 'doc-toolbar' },
    el(
      'div',
      {},
      el('h2', { className: 'section-title' }, 'Development Roadmap'),
      el('div', { className: 'meta-line' }, 'Generated tasks are planning artifacts — mark tasks completed only after implementing and checking them.'),
    ),
    el(
      'div',
      { className: 'doc-toolbar-group' },
      el('button', { type: 'button', className: 'btn btn-secondary', onClick: () => openAddTaskModal(null) }, createIcon('plus', 14), 'Add task'),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary',
          disabled: Boolean(streamState?.active),
          onClick: () => {
            if (tasks.length > 0) {
              confirmAction({
                title: 'Regenerate development roadmap?',
                message: 'Generating a new roadmap will replace the current task list. Consider exporting your project first if you want to keep existing task statuses.',
                confirmLabel: 'Regenerate roadmap',
                onConfirm: () => runGeneration(project.id, 'tasks'),
              });
            } else {
              runGeneration(project.id, 'tasks');
            }
          },
        },
        createIcon('refresh', 14),
        streamState?.active ? 'Generating roadmap...' : tasks.length > 0 ? 'Regenerate roadmap' : 'Generate Roadmap',
      ),
    ),
  );

  const container = el('div', { className: 'surface' }, header);
  const aiNotice = renderAiConfigNotice();
  if (aiNotice) container.appendChild(aiNotice);
  if (streamState?.error) container.appendChild(el('div', { className: 'notice notice-error' }, streamState.error));

  if (tasks.length === 0) {
    container.appendChild(
      el(
        'div',
        { className: 'empty-state' },
        el('h3', {}, 'No development tasks yet'),
        el('p', {}, 'Convert your PRD and Technical Architecture into sequenced tasks grouped across setup, design, backend, frontend, integrations, QA, and launch.'),
        el('div', { style: 'display:flex;gap:10px;justify-content:center;flex-wrap:wrap;' },
          el('button', { type: 'button', className: 'btn btn-primary', disabled: Boolean(streamState?.active), onClick: () => runGeneration(project.id, 'tasks') }, streamState?.active ? 'Generating...' : 'Generate Roadmap with Gemini'),
          el('button', { type: 'button', className: 'btn btn-secondary', onClick: () => openAddTaskModal(null) }, 'Add manual task'),
        ),
      ),
    );
    return el('div', {}, statusCounts, container);
  }

  // Filters
  const searchInput = el('input', {
    type: 'search',
    className: 'input',
    placeholder: 'Search tasks...',
    value: state.taskFilter.search,
    onInput: (e) => {
      state.taskFilter.search = e.target.value;
      renderCurrentProjectTab();
      const elFocus = document.getElementById('roadmap-search-input');
      elFocus?.focus();
      elFocus?.setSelectionRange(elFocus.value.length, elFocus.value.length);
    },
    id: 'roadmap-search-input',
  });

  const statusSeg = el(
    'div',
    { className: 'segmented' },
    ['All', ...TASK_STATUSES].map((st) =>
      el(
        'button',
        {
          type: 'button',
          className: `segmented-btn${state.taskFilter.status === st ? ' active' : ''}`,
          onClick: () => {
            state.taskFilter.status = st;
            renderCurrentProjectTab();
          },
        },
        st,
      ),
    ),
  );

  container.appendChild(el('div', { className: 'task-filters' }, statusSeg, searchInput));

  const q = state.taskFilter.search.trim().toLowerCase();
  const filtered = tasks.filter((t) => {
    if (state.taskFilter.status !== 'All' && t.status !== state.taskFilter.status) return false;
    if (q && !`${t.title} ${t.description} ${t.phase}`.toLowerCase().includes(q)) return false;
    return true;
  });

  if (filtered.length === 0) {
    container.appendChild(el('div', { className: 'empty-state-compact' }, el('strong', {}, 'No matching tasks'), el('p', {}, 'Try clearing the search query or selecting All statuses.')));
    return el('div', {}, statusCounts, container);
  }

  const byPhase = new Map();
  for (const t of filtered) {
    const ph = t.phase || 'Other';
    if (!byPhase.has(ph)) byPhase.set(ph, []);
    byPhase.get(ph).push(t);
  }

  for (const [phase, list] of byPhase.entries()) {
    const doneCount = list.filter((t) => t.status === 'Completed').length;
    container.appendChild(
      el(
        'div',
        { className: 'phase-group' },
        el(
          'div',
          { className: 'phase-title' },
          el('span', {}, phase),
          el('span', { className: 'meta-line tabular', style: 'margin:0;' }, `${doneCount}/${list.length} completed`),
        ),
        el(
          'div',
          { className: 'surface surface-flush' },
          list.map((t) => {
            const statusSelect = el(
              'select',
              {
                className: 'select',
                'aria-label': `Status for ${t.title}`,
                onChange: async (e) => {
                  const nextStatus = e.target.value;
                  try {
                    const data = await apiRequest(`/api/projects/${encodeURIComponent(project.id)}/tasks/${encodeURIComponent(t.id)}`, {
                      method: 'PATCH',
                      body: JSON.stringify({ status: nextStatus }),
                    });
                    state.activeProject = data.project;
                    await refreshOverview();
                    renderCurrentProjectTab();
                  } catch (err) {
                    showToast(err.message, true);
                  }
                },
              },
              TASK_STATUSES.map((st) => el('option', { value: st, selected: t.status === st }, st)),
            );

            return el(
              'div',
              { className: 'task-item' },
              el(
                'div',
                {},
                el('h4', { className: `task-title${t.status === 'Completed' ? ' completed' : ''}` }, t.title),
                t.description ? el('p', { className: 'task-desc' }, t.description) : null,
                el(
                  'div',
                  { className: 'meta-line tabular' },
                  el('span', {}, t.priority),
                  el('span', { 'aria-hidden': 'true' }, '·'),
                  el('span', {}, `Complexity ${t.complexity}`),
                  t.dependencies?.length ? el('span', { 'aria-hidden': 'true' }, '·') : null,
                  t.dependencies?.length ? el('span', {}, `Depends on: ${t.dependencies.join(', ')}`) : null,
                ),
                t.acceptanceCriteria?.length
                  ? el(
                      'div',
                      { className: 'task-details' },
                      el('strong', {}, 'Acceptance criteria:'),
                      el('ul', {}, t.acceptanceCriteria.map((ac) => el('li', {}, ac))),
                    )
                  : null,
              ),
              statusSelect,
              el(
                'div',
                { style: 'display:flex;gap:4px;' },
                el('button', { type: 'button', className: 'btn-text-sm', onClick: () => openAddTaskModal(t) }, 'Edit'),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn-text-sm',
                    style: 'color:var(--danger);',
                    onClick: () =>
                      confirmAction({
                        title: `Remove "${t.title}"?`,
                        message: 'This task will be removed from the project roadmap.',
                        confirmLabel: 'Remove task',
                        danger: true,
                        onConfirm: async () => {
                          const data = await apiRequest(`/api/projects/${encodeURIComponent(project.id)}/tasks/${encodeURIComponent(t.id)}`, { method: 'DELETE' });
                          state.activeProject = data.project;
                          await refreshOverview();
                          renderCurrentProjectTab();
                        },
                      }),
                  },
                  'Delete',
                ),
              ),
            );
          }),
        ),
      ),
    );
  }

  return el('div', {}, statusCounts, container);
}

function renderMemoryTab(project) {
  const notesField = el('textarea', {
    className: 'textarea textarea-lg',
    value: project.notes || '',
    placeholder: 'Record project preferences, constraints, links, or ongoing notes. Gemini includes these automatically in future generations.',
  });
  const saveNotesBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-primary',
      onClick: async () => {
        saveNotesBtn.disabled = true;
        try {
          const data = await apiRequest(`/api/projects/${encodeURIComponent(project.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ notes: notesField.value }),
          });
          state.activeProject = data.project;
          showToast('Saved project memory notes.');
        } catch (err) {
          showToast(err.message, true);
        } finally {
          saveNotesBtn.disabled = false;
        }
      },
    },
    'Save notes',
  );

  const dTitle = el('input', { className: 'input', placeholder: 'Decision title (e.g., Use PostgreSQL)' });
  const dSummary = el('input', { className: 'input', placeholder: 'Chosen decision' });
  const dRationale = el('input', { className: 'input', placeholder: 'Rationale or trade-off (optional)' });
  const addDecisionBtn = el(
    'button',
    {
      type: 'submit',
      className: 'btn btn-secondary',
    },
    'Add decision',
  );
  const decisionForm = el(
    'form',
    {
      onSubmit: async (e) => {
        e.preventDefault();
        if (!dTitle.value.trim() || !dSummary.value.trim()) {
          showToast('Enter both a decision title and summary.', true);
          return;
        }
        addDecisionBtn.disabled = true;
        try {
          const data = await apiRequest(`/api/projects/${encodeURIComponent(project.id)}/decisions`, {
            method: 'POST',
            body: JSON.stringify({ title: dTitle.value.trim(), decision: dSummary.value.trim(), rationale: dRationale.value.trim() }),
          });
          state.activeProject = data.project;
          showToast('Decision recorded in Project Memory.');
          renderCurrentProjectTab();
        } catch (err) {
          showToast(err.message, true);
        } finally {
          addDecisionBtn.disabled = false;
        }
      },
    },
    el(
      'div',
      { className: 'form-grid' },
      el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Title'), dTitle),
      el('div', { className: 'form-field' }, el('label', { className: 'form-label' }, 'Decision'), dSummary),
      el('div', { className: 'form-field form-field-full' }, el('label', { className: 'form-label' }, 'Rationale (optional)'), dRationale),
    ),
    el('div', { className: 'form-actions' }, addDecisionBtn),
  );

  const decisions = project.decisions || [];
  const decisionList =
    decisions.length === 0
      ? el('div', { className: 'empty-state-compact' }, el('p', {}, 'No key decisions recorded yet. Decisions added here automatically guide future PRD, architecture, and roadmap generation.'))
      : el(
          'div',
          { style: 'margin-top:16px;border-top:1px solid var(--border);' },
          decisions.map((d) =>
            el(
              'div',
              { className: 'decision-item' },
              el(
                'div',
                {},
                el('strong', {}, d.title),
                el('p', { style: 'margin:4px 0 0;font-size:13.5px;' }, d.decision),
                d.rationale ? el('p', { style: 'margin:2px 0 0;font-size:12.5px;color:var(--text-muted);' }, `Rationale: ${d.rationale}`) : null,
                el('div', { className: 'meta-line tabular' }, formatDate(d.createdAt)),
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn-text-sm',
                  style: 'color:var(--danger);',
                  onClick: async () => {
                    try {
                      const data = await apiRequest(`/api/projects/${encodeURIComponent(project.id)}/decisions/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
                      state.activeProject = data.project;
                      renderCurrentProjectTab();
                    } catch (err) {
                      showToast(err.message, true);
                    }
                  },
                },
                'Remove',
              ),
            ),
          ),
        );

  const exportCard = el(
    'section',
    { className: 'surface section-block' },
    el('h2', { className: 'section-title', style: 'margin-bottom:6px;' }, 'Export Project Artifacts'),
    el('p', { style: 'margin:0 0 16px;color:var(--text-secondary);font-size:13.5px;' }, 'Download structured files ready for your repository, team handoff, or the ', el('code', { className: 'mono' }, 'vibeworkflow'), ' CLI.'),
    el(
      'div',
      { className: 'export-grid' },
      el(
        'div',
        { className: 'export-option' },
        el('div', {}, el('h3', {}, 'vibeworkflow ZIP bundle'), el('p', {}, 'Folder with vibe.project.json, docs/PRD-*-MVP.md, docs/TechDesign-*-MVP.md, ROADMAP.md, AGENTS.md, and MEMORY.md.')),
        el('a', { href: `/api/projects/${encodeURIComponent(project.id)}/export?format=zip`, className: 'btn btn-primary', download: '' }, createIcon('download', 14), 'Download ZIP'),
      ),
      el(
        'div',
        { className: 'export-option' },
        el('div', {}, el('h3', {}, 'Combined Markdown'), el('p', {}, 'Single Markdown document combining brief, research, PRD, architecture, roadmap, and agent docs.')),
        el('a', { href: `/api/projects/${encodeURIComponent(project.id)}/export?format=markdown`, className: 'btn btn-secondary', download: '' }, createIcon('download', 14), 'Download .md'),
      ),
      el(
        'div',
        { className: 'export-option' },
        el('div', {}, el('h3', {}, 'Structured JSON'), el('p', {}, 'Full project record including document version history, tasks, decisions, and memory notes.')),
        el('a', { href: `/api/projects/${encodeURIComponent(project.id)}/export?format=json`, className: 'btn btn-secondary', download: '' }, createIcon('download', 14), 'Download .json'),
      ),
    ),
    el(
      'div',
      { className: 'code-block', style: 'margin-top:18px;' },
      el('div', { className: 'code-block-header' }, el('span', {}, 'Verify exported project with vibeworkflow CLI')),
      el('pre', {}, el('code', {}, `# Unzip into your app folder, then run:\nnpx vibeworkflow\nnpx vibeworkflow doctor`)),
    ),
  );

  return el(
    'div',
    {},
    el(
      'section',
      { className: 'surface' },
      el('h2', { className: 'section-title', style: 'margin-bottom:6px;' }, 'Project Memory Notes'),
      el('p', { style: 'margin:0 0 14px;color:var(--text-secondary);font-size:13.5px;' }, 'Keep durable context, preferences, and constraints here so you never have to repeat yourself across AI steps.'),
      notesField,
      el('div', { className: 'form-actions' }, saveNotesBtn),
    ),
    el(
      'section',
      { className: 'surface section-block' },
      el('h2', { className: 'section-title', style: 'margin-bottom:14px;' }, 'Key Decisions'),
      decisionForm,
      decisionList,
    ),
    exportCard,
  );
}

function renderCurrentProjectTab() {
  const main = document.getElementById('main-content');
  const project = state.activeProject;
  if (!project) {
    main.replaceChildren(
      el('div', { className: 'surface empty-state' }, el('h3', {}, 'Project not found'), el('p', {}, 'This project may have been deleted.'), el('a', { href: '#/', className: 'btn btn-primary' }, 'Back to Dashboard')),
    );
    return;
  }

  const header = el(
    'div',
    { className: 'page-header', style: 'margin-bottom:16px;' },
    el(
      'div',
      {},
      el('h1', { className: 'page-title' }, project.name),
      el(
        'div',
        { className: 'meta-line tabular', style: 'margin-top:6px;' },
        el('span', {}, STATUS_LABELS[project.status] || project.status),
        el('span', { 'aria-hidden': 'true' }, '·'),
        el('span', {}, project.idea?.platform || 'Web'),
        el('span', { 'aria-hidden': 'true' }, '·'),
        el('span', {}, `${project.progress.completedStages}/${project.progress.totalStages} stages ready`),
        el('span', { 'aria-hidden': 'true' }, '·'),
        el('span', {}, `Updated ${formatRelative(project.updatedAt)}`),
      ),
    ),
  );

  const tabBar = el(
    'nav',
    { className: 'workspace-tabs', role: 'tablist', 'aria-label': 'Project workspace sections' },
    WORKSPACE_TABS.map((t) =>
      el(
        'a',
        {
          href: `#/projects/${encodeURIComponent(project.id)}/${t.id}`,
          className: `tab-btn${state.route.tab === t.id ? ' active' : ''}`,
          role: 'tab',
          'aria-selected': state.route.tab === t.id ? 'true' : 'false',
        },
        createIcon(t.icon, 15),
        t.label,
      ),
    ),
  );

  let body;
  switch (state.route.tab) {
    case 'idea':
      body = renderIdeaTab(project);
      break;
    case 'research':
      body = renderDocumentSection({
        project,
        docType: 'research',
        title: 'AI Researcher',
        subtitle: 'Based on part1-deepresearch.md methodology',
        generateLabel: 'Generate Research',
        emptyTitle: 'Test your assumptions before writing specs',
        emptyDescription: 'Generate customer analysis, competitor research questions, opportunity hypotheses, and user validation experiments. Search grounding cites verified sources when available.',
        showSearchToggle: true,
      });
      break;
    case 'prd': {
      const prdMeta = project.documents?.prd?.meta;
      body = renderDocumentSection({
        project,
        docType: 'prd',
        title: 'Product Requirements Document',
        subtitle: 'Based on part2-prd-mvp.md methodology',
        generateLabel: 'Generate PRD',
        emptyTitle: 'No PRD created yet',
        emptyDescription: 'Generate an 18-section developer-ready PRD using your saved Product Brief, Research notes, and Project Memory decisions.',
        metaCheck: project.documents?.prd?.content?.trim()
          ? { ok: Boolean(prdMeta?.schemaVersion === 1), label: prdMeta?.schemaVersion === 1 ? 'vibeworkflow contract valid' : 'Metadata appended on export' }
          : null,
      });
      break;
    }
    case 'architecture': {
      const archMeta = project.documents?.architecture?.meta;
      body = renderDocumentSection({
        project,
        docType: 'architecture',
        title: 'Technical Architecture',
        subtitle: 'Based on part3-tech-design-mvp.md methodology',
        generateLabel: 'Generate Architecture',
        emptyTitle: 'No technical architecture yet',
        emptyDescription: 'Generate a stack recommendation tailored to your requirements, data models, API design, security considerations, trade-offs, and a readable architecture diagram.',
        metaCheck: project.documents?.architecture?.content?.trim()
          ? { ok: Boolean(archMeta?.schemaVersion === 1), label: archMeta?.schemaVersion === 1 ? 'vibeworkflow contract valid' : 'Metadata appended on export' }
          : null,
      });
      break;
    }
    case 'roadmap':
      body = renderRoadmapTab(project);
      break;
    case 'memory':
      body = renderMemoryTab(project);
      break;
    default:
      body = renderOverviewTab(project);
      break;
  }

  main.replaceChildren(header, tabBar, body);
}

async function handleRouteChange() {
  state.route = parseHash();
  const main = document.getElementById('main-content');

  try {
    if (state.route.view === 'dashboard') {
      await refreshOverview();
      renderSidebar();
      renderTopbar();
      renderDashboard();
    } else if (state.route.view === 'templates') {
      renderSidebar();
      renderTopbar();
      await renderTemplatesView();
    } else if (state.route.view === 'project') {
      if (!state.activeProject || state.activeProject.id !== state.route.projectId) {
        main.replaceChildren(el('div', { className: 'loading-skeleton' }, 'Loading project...'));
        await loadProject(state.route.projectId);
      }
      renderSidebar();
      renderTopbar();
      renderCurrentProjectTab();
    }
  } catch (err) {
    state.activeProject = null;
    renderSidebar();
    renderTopbar();
    main.replaceChildren(
      el(
        'div',
        { className: 'surface empty-state' },
        el('h3', {}, 'Unable to load view'),
        el('p', {}, err.message),
        el('a', { href: '#/', className: 'btn btn-primary' }, 'Back to Dashboard'),
      ),
    );
  }
}

function initStaticButtons() {
  const newBtn = document.getElementById('sidebar-new-project-btn');
  if (newBtn) {
    newBtn.replaceChildren(createIcon('plus', 15), 'New Project');
    newBtn.addEventListener('click', () => {
      closeMobileSidebar();
      openCreateProjectModal();
    });
  }
  const menuBtn = document.getElementById('mobile-menu-btn');
  if (menuBtn) {
    menuBtn.replaceChildren(createIcon('menu', 18));
    menuBtn.addEventListener('click', openMobileSidebar);
  }
  const closeBtn = document.getElementById('mobile-close-btn');
  if (closeBtn) {
    closeBtn.replaceChildren(createIcon('x', 18));
    closeBtn.addEventListener('click', closeMobileSidebar);
  }
  document.getElementById('sidebar-backdrop')?.addEventListener('click', closeMobileSidebar);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      closeMobileSidebar();
    }
  });
}

async function boot() {
  initStaticButtons();
  await refreshStatus();
  try {
    await refreshOverview();
  } catch {
    // surfaced on route render
  }
  window.addEventListener('hashchange', handleRouteChange);
  await handleRouteChange();
}

void boot();
