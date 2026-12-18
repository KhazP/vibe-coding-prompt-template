# AI Product Factory

AI Product Factory extends the `vibe-coding-prompt-template` repository with a local web workspace that guides a software idea from **Idea → Product Brief → Research → PRD → Technical Architecture → Development Roadmap → Export**.

All original prompt templates (`part1-deepresearch.md`–`part4-notes-for-agent.md`), documentation (`docs/`), templates (`templates/`), worked examples (`examples/first-project/`), and the `vibeworkflow` CLI (`cli/`) are preserved intact.

## Quick start

```bash
npm install
npm run build
npm run dev
```

Open `http://localhost:3000`.

- **AI Product Factory:** `/`
- **Templates & CLI view:** `/#/templates`
- **Original repository file browser:** `/repo`
- **Reading List example:** `/examples/first-project/`

## Gemini API configuration

AI generation runs strictly on the server using `@google/genai` (`ai.interactions.create`). The API key is never sent to the browser or stored in frontend code.

Configure environment variables (see `.env.example`):

```bash
GEMINI_API_KEY=your_server_side_api_key
GEMINI_MODEL=gemini-4-hydrogen
```

In AI Studio, add `GEMINI_API_KEY` in **Settings > Secrets**.

If `GEMINI_API_KEY` is unset, project creation, manual editing, version history, task management, project memory, and exports still work normally, and AI generation endpoints return a clear `503` response instead of fabricating outputs.

## Storage & persistence

Projects, document versions, decisions, and tasks are stored locally in `.data/projects/<id>.json` (gitignored) via an isolated repository layer (`lib/storage.mjs`) using atomic temp-file writes and strict path confinement. Override the storage path with `PRODUCT_FACTORY_DATA_DIR`.

## Exporting to `vibeworkflow`

Each project can be exported as:

- **ZIP bundle** (`vibe.project.json`, `docs/PRODUCT_BRIEF.md`, `docs/research-<slug>.md`, `docs/PRD-<slug>-MVP.md`, `docs/TechDesign-<slug>-MVP.md`, `docs/ROADMAP.md`, `AGENTS.md`, `MEMORY.md`)
- **Combined Markdown** (`.md`)
- **Structured JSON** (`.json`)

Exported PRD and Technical Architecture documents follow the repository's `docs/workflow/document-contract.md` fenced JSON metadata format, so you can unzip into an app folder and run:

```bash
npx vibeworkflow
npx vibeworkflow doctor
```

## Checks & tests

```bash
npm run lint     # Syntax checks for server, lib, and public scripts + CLI build
npm test         # Runs all 37 existing CLI tests + server/integration tests
```
