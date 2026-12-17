# Spec and Memory Drift Check

Use this when: three or more build slices have shipped, scope or stack changed mid-build, a fresh chat keeps repeating superseded assumptions, or you are preparing a release check.

## Quick Answer

Part 4 splits project state across four surfaces so daily prompts stay small: `docs/PRD-[AppName]-MVP.md`, `docs/TechDesign-[AppName]-MVP.md`, the short `agent_docs/` summaries, and `MEMORY.md`. Drift starts when a mid-build decision lands in `MEMORY.md` or in code without propagating back to `agent_docs/` and the fenced JSON metadata blocks.

Run a **read-only** drift audit first. Never let a coding agent resolve a mismatch on its own by rewriting the PRD to excuse unfinished or unapproved code.

## Common Drift Modes

1. **One-way `MEMORY.md` decisions:** A stack or scope pivot is logged under `MEMORY.md` (`Decisions`), while `agent_docs/product_requirements.md`, `agent_docs/tech_stack.md`, and the `mustHave`, `stack`, or `commands` JSON blocks in the PRD and Tech Design still describe the Day 1 plan. Fresh chats and `npx vibeworkflow` then re-introduce the old design.
2. **Silent out-of-scope creep:** An assistant adds extra routes, roles, queues, or flags listed under `Out of Scope (Not in MVP)` without an approved scope change, expanding the attack and test surface.
3. **Command and check drift:** `package.json` or test scripts change during Step 5, leaving `agent_docs/tech_stack.md`, `agent_docs/testing.md`, and the Tech Design `commands` metadata pointing at stale or missing checks.
4. **Reverse spec rewrites:** When an agent has write access to product specs during implementation, it may weaken acceptance criteria in `agent_docs/` or `PRD.md` to make a partial implementation pass review.

## Triage Rules

Classify every mismatch before editing any file:

- **Code gap:** The PRD is still right, and the code fell short. Fix the implementation or record the remaining slice in `MEMORY.md`.
- **Approved pivot:** You intentionally changed scope, stack, or commands. Update `agent_docs/`, the PRD or Tech Design prose, and their fenced `schemaVersion: 1` JSON blocks together so every surface agrees.
- **Unapproved creep:** Code implements something from `Out of Scope`. Remove the extra code, or explicitly promote the item into MVP scope with matching verification checks.

When collaborating across multiple tools or teammates, keep requirements read-only during build turns (either via `Protected areas` in `AGENTS.md` or by serving approved specs from a read-only MCP workspace such as [MySpec](https://myspec.dev?utm_source=github&utm_medium=pr&utm_campaign=github-khazp-vibe-coding-prompt-template) alongside local `docs/`), and update specs only in dedicated planning steps.

## Checklist

- [ ] Every active decision in `MEMORY.md` is reflected in `agent_docs/` and, if architectural or scope-changing, in the PRD or Tech Design.
- [ ] Fenced JSON metadata (`mustHave`, `stack`, `commands`) still matches the real app and `package.json` or build scripts.
- [ ] Every `mustHave` feature has behavior evidence (`Checked`) or is explicitly listed as pending in `MEMORY.md` (`Not checked`).
- [ ] No routes, tables, env vars, or UI flows exist for items still listed under `Out of Scope (Not in MVP)`.
- [ ] `AGENTS.md` lists the PRD and Tech Design under `Protected areas` so build turns ask before editing requirements.

## Example Prompt

```text
Run a read-only drift check across docs/PRD-*-MVP.md, docs/TechDesign-*-MVP.md,
agent_docs/, MEMORY.md, and the current codebase. Do not edit any files.

Report only concrete mismatches, grouped into:
1. Code gaps (specified in mustHave or Tech Design, missing or partial in code)
2. Stale docs or JSON metadata (decisions in MEMORY.md or package scripts not propagated)
3. Out-of-scope creep (code that implements items listed in Out of Scope)

For each mismatch, cite the doc section and file path, then ask me whether to
change the code, update the docs, or remove the extra scope.
```

## Links

- Document metadata rules: [Document contract](document-contract.md)
- Pre-build setup check: [Golden path checklist](golden-path-checklist.md)
- Tool permission boundaries: [AI agent security](../ai/agent-security.md)
- Build review gate: [Review checklist](../../templates/REVIEW-CHECKLIST.md)
