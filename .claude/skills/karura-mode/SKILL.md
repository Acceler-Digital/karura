---
name: karura-mode
description: Helps check and change the KARURA mode (large-scale, small/medium-scale, PoC, etc.). Reads the change plan that `karura mode` produces, explains in the user's language what changing the mode will do, and shows the command the user runs in their own terminal. The skill itself never changes the mode. Use it when the user wants to change the mode ("move from PoC to medium", "switch to the large mode"), asks about the current or available modes ("what mode is this project in?", "which modes are there?"), or asks what to do after changing the mode ("I finished changing the mode").
argument-hint: "[mode-id]"
---

# Changing the KARURA mode

The CLI (`karura mode <mode-id>`) is what changes the mode. It asks the user to confirm the changes, then replaces KARURA's files (skills, `CLAUDE.md`, the artifact flow, etc.) with the versions for the new mode.

This skill reads the plan with the CLI's `--dry-run --json` and explains what the change will do, what the user could lose, and what to do next. Explain in the language the user is using. The user runs the actual change in a separate terminal.

## Rules you must follow

1. **Do not run `karura` commands that write**: the only `karura` commands you may run are `karura mode --json`, `karura mode <mode-id> --dry-run --json`, and `karura --help`. Changing the mode and installing are things the user does in their own terminal while answering the CLI's questions.
2. **Do not edit files**: do not edit KARURA's files (`.claude/`, `CLAUDE.md`, the artifact flow, etc.) or `.karura/`. The only exceptions are these two, and only when the user asks:
   - Merging `*.karura.*` files after the mode change (editing the original file and deleting the `*.karura.*` file; step 6)
   - Fixing a broken `.claude/settings.json` ([When the CLI fails](#when-the-cli-fails)). Never edit the manifest (`.karura/manifest.json`)
3. **Do not touch artifacts**: do not move, delete, or recreate the artifacts under `docs/`. The user recreates them by calling the relevant skill.
4. **Do not recommend a mode**: if asked which mode is best, only show each mode's `description`.
5. **Do not decide the answers to the CLI's questions**: explain what each choice does, and leave the choice to the user.
6. **Do not guess**: base every explanation only on the CLI's output (the plan JSON, diffs, and error messages) and the files in the project. Do not guess why the user changed a file.

## Steps

### 1. Check the current mode

Run `karura mode --json` in the project root. The project root is the folder that contains `.karura/manifest.json`. If the folder where Claude Code was opened does not have it, search the parent folders in order. If none has it, run the command in the folder where Claude Code was opened (the CLI then reports that KARURA is not installed).

On success, it returns JSON like this:

```json
{
  "current": "large",
  "modes": [
    { "id": "large", "label": "Large-scale development", "description": "...", "notice": "..." },
    { "id": "poc", "label": "PoC", "description": "...", "notice": "..." }
  ]
}
```

- If it fails, follow [When the CLI fails](#when-the-cli-fails) and stop
- If the user only asked about the current or available modes, show the current mode and the available modes as `label` (mode ID) with their `description`, and stop

### 2. Decide the target mode

- If the user says they have finished changing the mode, go to step 6
- If the argument (`$ARGUMENTS`) or the user's words identify exactly one entry in `modes[]`, use it. The user does not have to say the mode ID ("medium", "PoC", etc.); it is enough if `label` and `description` narrow it down to one
- If the current mode the user mentions ("from PoC", etc.) differs from `current`, tell them the current mode is `current`, then continue
- If the target is still unclear, show the available modes as `label` (mode ID) with their `description`, and let the user choose
- If the target is the same as the current mode (`current`), tell the user the project is already in that mode, and stop

### 3. Read the plan

In the same folder as step 1, run `karura mode <mode-id> --dry-run --json`. This command writes nothing. If it fails, follow [When the CLI fails](#when-the-cli-fails) and stop.

On success, it returns JSON like this. Keep it in mind, because step 6 uses it.

```json
{
  "from": { "id": "large", "label": "Large-scale development" },
  "to": { "id": "poc", "label": "PoC", "notice": "..." },
  "files": [
    { "path": ".claude/skills/d1-use-case-list/SKILL.md", "action": "overwrite" },
    { "path": ".claude/skills/d1-use-case-list/template.md", "action": "conflict", "reason": "modified", "diff": "--- ...\n+++ ...\n" }
  ],
  "artifacts": {
    "unused": [{ "path": "docs/...", "name": "..." }],
    "changed": [{ "path": "docs/...", "name": "...", "skill": "..." }],
    "missing": [{ "path": "docs/...", "name": "...", "skill": "..." }]
  },
  "disclaimer": "..."
}
```

| Key | Meaning |
|---|---|
| `files[].action` | `create` (create it) / `restore` (recreate a KARURA file the user deleted, without asking) / `overwrite` (update it) / `skip` (leave it; never a file the user modified) / `delete` (delete it) / `merge` (add missing settings to `.claude/settings.json`) / `conflict` (ask the user) |
| `files[].reason` | Only for `conflict`. `modified` (the user modified it) / `modified-same` (the user modified it, or chose "keep" for it in a previous mode change, and KARURA's version is the same in the old and new modes) / `modified-unused` (the user modified it, and the new mode does not use it) / `user-created` (a user file not in the manifest, at the same path as KARURA's new version: a file the user created, or one they chose to keep in a previous mode change) |
| `files[].diff` | Only for `conflict`. For `modified`, `modified-same`, and `modified-unused`, the `-` side is the version KARURA wrote and the `+` side is the user's version. For `user-created`, the `-` side is KARURA's new version and the `+` side is the user's version. Empty when something other than a file (such as a folder) is at that path |
| `artifacts.unused` | Artifact files that the new mode no longer uses |
| `artifacts.changed` | Artifact files used in both modes, whose skill changes in the new mode |
| `artifacts.missing` | Artifacts the new mode uses that do not exist yet. `path` may contain `<…>` |
| `artifacts.*[].skill` | The name of the skill that creates the artifact, without a leading `/` |

### 4. Explain the impact

Explain the plan in this order. Leave out anything with no entries.

1. **The old and new modes**: `label` (mode ID) of `from` and `to`
2. **Notes for this mode**: show `to.notice`
3. **Files to review**: show the files whose `action` is `conflict`, with what their `reason` means (the table in step 3). Summarize from both the `-` and `+` lines of `diff` what the user changed from KARURA's version (added, removed, or rewrote). Then explain what each answer does, by `reason`:

   | `reason` | Keep | Overwrite |
   |---|---|---|
   | `modified`, `user-created` | Keeps the user's file, and saves KARURA's new version next to it as `*.karura.*` (for example, `SKILL.karura.md` for `SKILL.md`) | Copies the user's file to `.karura/backup/<date-time>/`, then replaces it with KARURA's version |
   | `modified-same` | Keeps the user's file as it is. KARURA's version is the same in both modes, so no new `*.karura.*` file is saved | Same as `modified` |
   | `modified-unused` | Keeps the user's file as it is, as the user's own file, even though the new mode does not use it | Copies the user's file to `.karura/backup/<date-time>/`, then deletes it |

   - For `modified-same`, add that the user may want to check whether the file still fits the new mode's set of artifacts
   - If `diff` is empty, tell the user that something other than a file (such as a folder) is at that path
   - If `diff` is long, only say which sections (headings) were changed
4. **Skills added, removed, or changed**: group the entries in `files[]` under `.claude/skills/<skill-name>/` by skill name. Using the actions other than `skip`, sort them into the three groups below, and show them by skill name. Leave out skills that only have `skip` or `conflict` with `reason` `modified-same` (KARURA's version does not change; item 3 covers them)
   - Added: skills where everything is `create` or `conflict` with `reason` `user-created`. If there is a `conflict`, add that the file becomes KARURA's version only if the user chooses "overwrite"
   - Removed: skills where everything is `delete` or `conflict` with `reason` `modified-unused`. If there is a `conflict`, add that choosing "keep" leaves the file, and that if `SKILL.md` remains, Claude Code keeps loading the skill
   - Changed: skills that are neither added nor removed. The new mode still uses them, and their contents change to the new mode's version. If there is a `conflict`, add that, as in item 3, the result depends on the answer
5. **KARURA files other than skills**: show the files outside `.claude/skills/` (`CLAUDE.md`, `.claude/hooks/`, `scripts/`, etc.) whose `action` is neither `skip` nor `conflict`, with their path and action. For `restore`, add that it recreates a file the user deleted, without asking
6. **Artifacts no longer used**: show `artifacts.unused` with the path and artifact name (`name`). The CLI asks whether to move them (step 5, item 2)
7. **Artifacts whose skill changes**: show `artifacts.changed` with the path and artifact name. They were made with the previous mode's skill, so suggest considering recreating them with the new mode's skill (`/<skill>`)
8. **Artifacts that do not exist yet**: show `artifacts.missing` with the path and artifact name, and the skill to call to create each one (`/<skill>`)
9. **Disclaimer**: show `disclaimer`

### 5. Show the command

Show, in a code block, the commands the user types in a separate terminal (PowerShell, Command Prompt, Terminal, etc.). Commands run inside Claude Code (such as with `!`) do not run in a terminal, and the CLI refuses to change the mode there, so tell the user to run them outside Claude Code.

- Use the absolute path of the project root found in step 1 as the `cd` target, enclosed in `"` (so that paths with spaces work)
- On Windows, show `cd` for PowerShell, and `cd /d` for Command Prompt so that it can change drives. If you do not know which one the user uses, show both

```text
cd "C:\Users\me\project"
karura mode poc
```

Also tell the user that the CLI asks the following questions in this order, and what each choice does. At any question, Esc, Ctrl+C, or Ctrl+D cancels, and none of KARURA's files change (only the diff report `.karura/reports/mode-change-<date-time>.diff` is left).

1. **What to do with the files to review** (only when there is a `conflict`. One answer applies to all the files; the user cannot choose per file)
   - Keep (choose 1) or overwrite (choose 2): what happens depends on `reason`, as in the table in step 4, item 3
   - Cancel (choose 3): ends without changing anything. Pressing Enter alone also cancels
2. **Whether to move the artifacts no longer used** (only when there are `artifacts.unused`)
   - `y` moves them to `.karura/backup/<date-time>/`. `N` or Enter alone leaves them where they are. Either way, the mode change continues
3. **Final confirmation**
   - After the new mode's notice and the disclaimer appear, typing the new mode's ID starts the change. Enter alone cancels

Also tell the user that, in the backup folder, a folder named `.claude` and a file named `CLAUDE.md` are saved with `.bk` added to their names (`.claude.bk/`, `CLAUDE.md.bk`), so that Claude Code does not load them. To restore a backed-up file, remove `.bk` before copying it back.

After the user answers all the questions and before it writes anything, the CLI checks whether the files have changed, and stops if they have. Tell the user not to change files in an editor or elsewhere while answering.

Finally, ask the user to tell you when they have finished, and wait for their reply.

### 6. After the change

When the user says they have finished, do the following.

1. **Check that the mode changed**: run `karura mode --json` and check that `current` is the new mode ID. If it is not, ask what the CLI printed, guide the user as below, and stop

   | CLI output | Guidance |
   |---|---|
   | `Canceled. Nothing was changed.` | Neither KARURA's files nor the artifacts changed. If `The diff report was kept: …` follows, only the diff report remains. To change the mode, run the same command again |
   | `Error: Run the mode change in a terminal, so that you can confirm what will change.` | Tell the user to run it in a separate terminal, not inside Claude Code |
   | `Error: KARURA is not installed in` | The `cd` did not reach the project root. Tell the user to check the path and the drive (Command Prompt needs `cd /d`). Do not suggest `karura init` |
   | `Error: The following files changed while you were answering:` | Nothing changed. Files changed during the questions, so the plan changed too. Start again from step 3 |
   | `Error: Cannot change the mode because the following files cannot be written:` | Nothing changed. Tell the user the listed files and reasons (hard link, write permission, etc.), and to fix them and run the command again |
   | `Error: Could not finish changing the mode.` | The change stopped partway. Tell the user the next step shown from the second line on (such as closing the file in another app), and that running the same command again finishes the change |
   | Any other output starting with `Error:` | Follow [When the CLI fails](#when-the-cli-fails) |

2. **Guide merging `*.karura.*` files**: if the keys of `files` in `.karura/manifest.json` include `*.karura.*` paths (for example, `.claude/skills/d1-use-case-list/template.karura.md`), compare each with its original file (for example, `template.md`) and explain the differences. Tell the user to merge the changes in KARURA's version into the original file, then delete the `*.karura.*` file. Edit the file to merge or delete the `*.karura.*` file only when the user asks
3. **Guide the artifacts**: show `artifacts.changed` and `artifacts.missing` from the plan read in step 3, in the order they appear in the plan, with the skill to call (`/<skill>`)
4. **Suggest a new session**: tell the user to continue in a new Claude Code session, so that the changed skills and `CLAUDE.md` are loaded

If the plan from step 3 is not available because the conversation was interrupted (for example, the skill was called in a new session), skip item 3. Running `--dry-run` after the mode change targets the current mode, so it only returns an empty plan.

## When the CLI fails

Identify the kind of failure from the CLI's exit code and the first line of standard error, and guide the user as follows.

| CLI result | How to tell | Guidance |
|---|---|---|
| The `karura` command does not exist | `command not found`, `is not recognized`, etc. | Show the command to install KARURA. Match the version to `karuraVersion` in `.karura/manifest.json` (`npm install -g @acceler-digital/karura@<version>`). If there is no `manifest.json`, show the command without a version |
| The installed KARURA is too old | Exit code 2, with `Unknown command: mode`, `Unknown option '--json'`, etc. | The installed version does not support modes. As when the `karura` command does not exist, show the command to reinstall the `karuraVersion` version |
| Not installed | `Error: KARURA is not installed in` | If step 1 did not find `.karura/manifest.json`, this is an install, not a mode change. Tell the user to run `karura init --mode <mode-id>` in a separate terminal. The available modes are listed under "Modes" in `karura --help` |
| The version differs from the one installed | `Error: This project was installed with KARURA` | Show the command on the second line of the output, which reinstalls the version that was installed |
| A settings file is broken | `Error: .karura/manifest.json is broken`, `Error: .claude/settings.json is broken` | Tell the user the fix shown on the second line. If the manifest (`manifest.json`) is broken, ask the user which mode they installed, and tell them to reinstall with `karura init --mode <mode-id>` in a separate terminal. For `settings.json`, show where the JSON is broken; you may fix it if the user asks (rule 2) |
| A defect in the KARURA package | Output starting with `Error: Could not build the files to install`, `Error: Cannot read module/modes.json`, or `Error: module/modes.json is broken` | This is a defect in the KARURA package, not in the user's environment. Show the CLI's output as it is, and tell the user to report it to the KARURA developers (https://github.com/Acceler-Digital/karura/issues) |
| Anything else | — | Show the CLI's output as it is, and tell the user the next step shown from the second line on |
