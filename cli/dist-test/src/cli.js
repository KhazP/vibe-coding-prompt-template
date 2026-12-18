import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, relative } from 'node:path';
import { documentPaths, readManifest } from './core/project.js';
import { doctor, METADATA_REFERENCES } from './core/doctor.js';
import { metadataSource, parsePrdMeta, parseTechMeta } from './core/meta.js';
import { remainingPlaceholders } from './core/placeholders.js';
import { scaffold, resolveTemplatesDir, ALL_TOOLS } from './core/scaffold.js';
/** The installed package version, recorded as templateVersion in new manifests. */
function packageVersion() {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
}
/** Template labels (e.g. "[framework]") still present in a document's JSON metadata. */
function unfilledMetadata(path, reference) {
    const declared = join(resolveTemplatesDir(), reference);
    if (!existsSync(declared))
        return [];
    return remainingPlaceholders(metadataSource(readFileSync(path, 'utf8')), readFileSync(declared, 'utf8'));
}
const USAGE = `vibeworkflow — agent-driven Step 4 automation for the vibe-coding workflow

This tool is designed to be run BY an AI coding agent (Claude Code, Cursor,
Codex, Gemini CLI, ...), not by hand. In your AI tool, say:

  Run "npx vibeworkflow" and follow its instructions.

Usage:
  vibeworkflow [init] [flags]    Smart default: scaffold skills + kickoff when
                                 docs are missing, full scaffold when they exist
  vibeworkflow doctor [flags]    Validate a project against the golden-path checklist

init flags:
  --prd <path>         PRD path (default: auto-detect in <dir> or <dir>/docs)
  --techdesign <path>  Tech Design path (default: auto-detect in those folders)
  --tools <list>       Comma-separated: claude,cursor,codex,gemini,copilot,local
                       (default: auto-detect installed AI tools)
  --ai                 Include agent-permissions.example.json (AI features in scope)
  --skills-only        Install workflow skills without generating project setup
  --dry-run            Preview affected files without writing
  --force              Overwrite files that already exist (default: keep them)
  --json               Emit machine-readable JSON
  --dir <path>         Target directory (default: current directory)

doctor flags:
  --dir <path>         Project directory (default: current directory)
  --strict             Treat warnings as failures
  --json               Emit machine-readable JSON

Environment:
  VIBE_TEMPLATES_DIR   Override templates source directory
`;
function parseArgs(argv) {
    const out = {};
    const booleans = new Set(['help', 'json', 'ai', 'force', 'strict', 'dry-run', 'skills-only']);
    const strings = new Set(['prd', 'techdesign', 'tools', 'dir']);
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i] === '-h' ? '--help' : argv[i];
        if (!arg.startsWith('-')) {
            if (out.command || !['init', 'doctor'].includes(arg))
                throw new Error(`Unexpected argument: ${arg}`);
            out.command = arg;
            continue;
        }
        const match = /^--([^=]+)(?:=(.*))?$/.exec(arg);
        if (!match)
            throw new Error(`Unknown option: ${arg}`);
        const [, key, inline] = match;
        if (booleans.has(key)) {
            if (inline !== undefined && inline !== 'true' && inline !== 'false')
                throw new Error(`--${key} expects true or false`);
            Object.assign(out, { [key === 'dry-run' ? 'dryRun' : key === 'skills-only' ? 'skillsOnly' : key]: inline !== 'false' });
        }
        else if (strings.has(key)) {
            const value = inline ?? argv[++i];
            if (!value || value.startsWith('-'))
                throw new Error(`--${key} requires a value`);
            Object.assign(out, { [key]: value });
        }
        else
            throw new Error(`Unknown option: --${key}`);
    }
    if (out.command === 'doctor' && ['prd', 'techdesign', 'tools', 'ai', 'force', 'dryRun', 'skillsOnly'].some(k => k in out)) {
        throw new Error('doctor accepts only --dir, --strict, --json and --help');
    }
    if (out.command !== 'doctor' && out.strict !== undefined)
        throw new Error('--strict is only valid with doctor');
    return out;
}
function isTty() {
    return process.stdin.isTTY === true && process.stdout.isTTY === true;
}
function parseToolsFlag(raw) {
    const values = raw.toLowerCase().split(',').map(t => t.trim());
    if (values.some(t => !ALL_TOOLS.includes(t)))
        throw new Error(`Invalid tools: ${raw}`);
    return [...new Set(values)];
}
// Detect which AI coding tools are in play. Directory presence (project, then
// home) is the primary signal; env vars set by agent CLIs are additive bonuses.
export function detectTools(projectDir, home = homedir()) {
    const found = new Set();
    if (process.env.CLAUDECODE || process.env.CLAUDE_CODE_ENTRYPOINT)
        found.add('claude');
    if (process.env.CURSOR_TRACE_ID)
        found.add('cursor');
    for (const base of [projectDir, home]) {
        if (existsSync(join(base, '.claude')))
            found.add('claude');
        if (existsSync(join(base, '.cursor')))
            found.add('cursor');
        if (existsSync(join(base, '.codex')))
            found.add('codex');
        if (existsSync(join(base, '.gemini')))
            found.add('gemini');
    }
    if (existsSync(join(projectDir, '.github', 'copilot-instructions.md')))
        found.add('copilot');
    return [...found];
}
function resolveMeta(prdPath, techPath) {
    const prd = prdPath && existsSync(prdPath) ? parsePrdMeta(readFileSync(prdPath, 'utf8')) : undefined;
    const tech = techPath && existsSync(techPath) ? parseTechMeta(readFileSync(techPath, 'utf8')) : undefined;
    return { prd, tech };
}
function kickoffPrompt(skillEntryPath) {
    return `Read ${skillEntryPath} and inspect the workspace before asking questions.
Route by the user's situation: start something new, continue a project, or fix something broken.
Existing files are evidence to inspect, not proof that planning or verification is complete.
For a new project choose Quick, Guided, or Deep planning appropriate to its scope.
Ask one question at a time by default; if the user answers several at once, accept those answers.
Reuse Handoff Context. Ask only unresolved, relevant questions.
For existing work use vibe-change; for failures use vibe-debug. Do not restart planning.
After new-project documents exist, run npx vibeworkflow, fill placeholders, then run doctor.
Doctor checks setup only: build and behavior remain Not checked until actually exercised.
Build within the user's approved scope and report Changed, Checked, Not checked, Next decision, Recovery.`;
}
const HUMAN_BANNER = `┌─────────────────────────────────────────────────────────────────────┐
│  vibeworkflow is designed to be driven by your AI coding agent,     │
│  not run by hand.                                                   │
│                                                                     │
│  Open your AI tool (Claude Code, Cursor, Codex, Gemini CLI, ...)    │
│  and say:                                                           │
│                                                                     │
│      Run "npx vibeworkflow" and follow its instructions.            │
│                                                                     │
│  Your agent will interview you, write the planning docs, and        │
│  scaffold the project. You only answer its questions.               │
└─────────────────────────────────────────────────────────────────────┘`;
async function runInit(args) {
    const dir = resolve(args.dir ?? '.');
    const found = args.skillsOnly || (args.prd && args.techdesign) ? {} : documentPaths(dir, { prd: !!args.prd, techdesign: !!args.techdesign });
    const prdPath = args.prd ? resolve(dir, args.prd) : found.prd;
    const techPath = args.techdesign ? resolve(dir, args.techdesign) : found.techdesign;
    for (const path of [prdPath, techPath])
        if (path && !existsSync(path))
            throw new Error(`Document not found: ${path}`);
    const tools = args.tools ? parseToolsFlag(args.tools) : readManifest(dir)?.tools ?? detectTools(dir);
    const toolsSource = args.tools ? 'flags' : readManifest(dir) ? 'manifest' : 'detected';
    if (args.skillsOnly || !prdPath || !techPath) {
        // Kickoff: docs are missing. Scaffold the skill files first so the agent
        // instructions below always point at files that exist.
        const result = scaffold({
            targetDir: dir,
            tools,
            skillsOnly: true,
            overwrite: args.force === true,
            dryRun: args.dryRun,
            onPlan: plan => { if (args.force && !args.json)
                console.log(`Affected files (before writing):\n${plan.join("\n")}`); },
        });
        const skillEntry = '.agents/skills/vibe-workflow/SKILL.md';
        const missing = args.skillsOnly ? '' : [!prdPath ? 'PRD' : null, !techPath ? 'Tech Design' : null].filter(Boolean).join(' and ');
        const prompt = kickoffPrompt(skillEntry);
        if (args.json) {
            console.log(JSON.stringify({
                kind: args.skillsOnly ? 'vibeworkflow-skills' : 'vibeworkflow-kickoff',
                dir,
                missing,
                tools,
                toolsSource,
                dryRun: args.dryRun === true,
                files: result.files,
                skipped: result.skipped,
                prompt,
            }, null, 2));
            return;
        }
        if (args.dryRun) {
            console.log(`Preview only; would write:\n${result.files.join('\n')}`);
            return;
        }
        if (missing)
            console.log(`\nNo ${missing} found in ${dir}.`);
        console.log(`Installed ${result.files.length} skill files (${result.skipped.length} already existed).`);
        if (tools.length > 0)
            console.log(`Detected AI tools: ${tools.join(', ')}`);
        console.log('\n--- AGENT INSTRUCTIONS ---\n');
        console.log(prompt);
        console.log('\n--- END AGENT INSTRUCTIONS ---');
        if (isTty()) {
            console.log('');
            console.log(HUMAN_BANNER);
        }
        return;
    }
    const { prd, tech } = resolveMeta(prdPath, techPath);
    const shown = (path) => relative(dir, path).replace(/\\/g, '/');
    if (!prd)
        throw new Error(`${shown(prdPath)} has missing or invalid PRD metadata; use the JSON contract from Part 2 or ${METADATA_REFERENCES.prd} before setup`);
    if (!tech)
        throw new Error(`${shown(techPath)} has missing or invalid Tech Design metadata; use the JSON contract from Part 3 or ${METADATA_REFERENCES.techdesign} before setup`);
    if (tech.appName && prd.appName !== tech.appName)
        throw new Error('PRD and Tech Design belong to different projects');
    for (const [path, reference] of [[prdPath, METADATA_REFERENCES.prd], [techPath, METADATA_REFERENCES.techdesign]]) {
        const unfilled = unfilledMetadata(path, reference);
        if (unfilled.length)
            throw new Error(`${shown(path)} metadata still has template placeholders: ${unfilled.join(', ')}; fill them in before setup`);
    }
    const documents = {
        prd: relative(dir, prdPath).replace(/\\/g, '/'),
        techdesign: relative(dir, techPath).replace(/\\/g, '/'),
    };
    const result = scaffold({
        targetDir: dir,
        prd,
        tech,
        documents,
        tools,
        aiInScope: args.ai,
        overwrite: args.force === true,
        dryRun: args.dryRun,
        onPlan: plan => { if (args.force && !args.json)
            console.log(`Affected files (before writing):\n${plan.join("\n")}`); },
    });
    if (!existsSync(join(dir, 'vibe.project.json'))) {
        if (Object.values(documents).every(p => !p.startsWith('..') && !p.includes(':'))) {
            if (!args.dryRun)
                writeFileSync(join(dir, 'vibe.project.json'), JSON.stringify({ schemaVersion: 1, templateVersion: packageVersion(), mode: 'guided', tools, documents }, null, 2) + '\n', { flag: 'wx' });
            result.files.push('vibe.project.json');
        }
    }
    if (args.json) {
        console.log(JSON.stringify({
            kind: 'vibeworkflow-init',
            dir,
            tools,
            toolsSource,
            documents,
            dryRun: args.dryRun === true,
            files: result.files,
            skipped: result.skipped,
            remainingPlaceholders: result.remainingPlaceholders,
        }, null, 2));
        return;
    }
    if (args.dryRun) {
        console.log(`Preview only; would write:\n${result.files.join('\n')}`);
        return;
    }
    console.log(`\nScaffolded ${result.files.length} files into ${dir}`);
    if (result.skipped.length > 0) {
        console.log(`Kept ${result.skipped.length} existing files (use --force to overwrite).`);
    }
    if (tools.length > 0) {
        console.log(`Tool configs (${toolsSource}): ${tools.join(', ')}`);
    }
    else {
        console.log('No AI tools detected — pass --tools claude,cursor,... to add tool configs.');
    }
    if (result.remainingPlaceholders.length > 0) {
        console.log('\nPunch-list (agent: fill these from the PRD and Tech Design):');
        for (const r of result.remainingPlaceholders) {
            console.log(`  ${r.file}: ${r.placeholders.join(', ')}`);
        }
    }
    else {
        console.log('\nNo remaining placeholders.');
    }
    console.log('\nNext steps (for the agent):');
    console.log(`  1. Read AGENTS.md, then ${documents.prd} and ${documents.techdesign}.`);
    console.log('  2. Fill the placeholders above from those docs.');
    console.log('  3. Verify with: npx vibeworkflow doctor');
    console.log('  4. Build the next agreed slice within the user’s authorization, then verify behavior.');
    if (isTty()) {
        console.log('');
        console.log(HUMAN_BANNER);
    }
}
async function runDoctor(args) {
    const dir = resolve(args.dir ?? '.');
    const result = doctor({ projectDir: dir, strict: args.strict });
    if (args.json) {
        console.log(JSON.stringify({ kind: 'vibeworkflow-doctor', ...result }, null, 2));
    }
    else {
        for (const f of result.findings) {
            console.log(`[${f.severity.toUpperCase()}] ${f.message}`);
        }
        if (result.ok) {
            console.log('\nSetup checked.');
        }
        else {
            console.log('\nSetup incomplete — resolve the findings above.');
        }
    }
    if (!args.json)
        console.log('Build: Not checked.\nBehavior: Not checked.');
    process.exitCode = result.ok ? 0 : 1;
}
async function main() {
    try {
        const args = parseArgs(process.argv.slice(2));
        if (args.help) {
            console.log(USAGE);
            return;
        }
        if (args.command === 'doctor')
            await runDoctor(args);
        else
            await runInit(args);
    }
    catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
void main();
