[中文](./README.md) | [English](./README_EN.md)

# @dsh-external/ui-prompt-optimizer

## Introduction

`ui-prompt-optimizer` is the prompt-optimization plugin for DSH clients. It adds an icon button to the conversation composer that opens a **preview panel**: the selected model rewrites the unsent draft into one or more candidates, and you preview, regenerate, or switch rewrite templates before anything replaces the draft. After applying a candidate the button becomes an undo control that restores the original prompt.

Targets **DSH 0.4.0-rc.1** and reads correctly in both light and dark themes. This is a **Web client plugin**: it affects the Web and Desktop surfaces only.

## Install

```bash
# Build (Node.js 22/24+; no dsh source checkout required)
npm install
npm run build

# Install into a profile from the local directory (or from the packed tarball)
dsh plugin --profile desktop add E:/Git/dsh-plugin/ui-prompt-optimizer
```

Build products: a **self-contained** host bundle `lib/index.js` (zod and `@deepseek-ai/dsh-*` helpers inlined) and the client bundle `lib/client.js`. Packaged installs resolve runtime dependencies only from the plugin's own directory, so an unbundled host entry stops the row with `failed to import`.

## Usage

1. Open a session and type an unsent draft.
2. Click the sparkles button in the composer tool row.
3. In the **preview panel**, wait for the candidates; pick a rewrite template or press 换一批 (regenerate).
4. 「使用此版本」(use this version) replaces the draft; 「复制」copies one candidate; 「关闭」or `Esc` discards the run.
5. After replacing, the undo button restores the original prompt.

Failures, timeouts, and partial failures are reported in place — never silently. Closing the panel aborts every generation still running.

## Settings

Settings → **提示词优化**, readable in both themes.

| Setting | Control | Meaning |
|---|---|---|
| Optimization model | select | Follow the default-model selection, or any registered provider/model |
| Reasoning effort | segmented | Follow the model default, or one of the model's effort levels |
| System prompt | textarea | Full override of the rewrite system prompt; empty keeps the built-in one |
| Style | presets + textarea | Concise / detailed / structured / polite / keep-voice, then freely editable |
| Templates | list | Named rewrite instructions, selectable per run in the preview panel |
| Candidate count | select | 1–8 candidates per run |
| Concurrency | select | 1–8 candidates generating at once |
| Per-candidate timeout | number (seconds) | 5–300 s; a timed-out candidate counts as failed, others still return |

Settings are stored **deployment-side** and shared by every session and browser; the browser keeps a localStorage mirror for first paint only. Changes take effect on the next run without a restart.

### Data

```ts
interface PromptOptimizerConfig {
  model: { provider: string; model: string } | null   // null follows the default model
  reasoningEffort: string | null                       // null follows the model's default
  systemPrompt: string | null                          // null keeps the built-in prompt
  style: string | null                                 // appended style directive
  templates: { id: string; name: string; instruction: string }[]
  candidateCount: number                               // 1-8
  concurrency: number                                  // 1-8
  timeoutMs: number                                    // 5000-300000
}
```

Storage: DSH domain `dsh_external_prompt_optimizer` (version `1`), table `config`, row `default`. Documents written by earlier releases load unchanged; new fields take their defaults (2 candidates, concurrency 2, 60 s timeout).

## Features

- **Preview before replace** — candidates never overwrite the draft until explicitly applied; a draft edited during generation is left untouched.
- **Multiple candidates** — compare rewrites side by side and regenerate on demand.
- **Prompts, styles, templates** — three levels of customization; templates are picked per run.
- **Concurrency and timeouts** — bounded parallel generation with a per-candidate deadline; disconnects and panel dismissal abort all in-flight runs; partial failures return the surviving candidates with reasons.
- **Undo** — restore the original prompt after applying; clearing the draft resets the button.
- **Collapsible and resizable panel** — the header button **or a click outside the panel** folds it to its title bar without interrupting generation (a fold keeps the custom width and the bottom edge and drops the height to the bar); drag the top-left grip to resize it within the window; only the close button or `Esc` dismisses it. Fold, close, and regenerate are icon buttons with hover names; the panel is opaque, with no transparency or frosted-glass effects.
- **Transitions** — opening, folding/unfolding, and closing animate smoothly through position and size only (no fades; resizing stays instant under the pointer), and animations turn off under the system's reduce-motion preference.
- **Theme-aware** — DSH dual-theme tokens only (`--dsw-alias-*`), no light-only fallback colors.

### Host API

`POST /api/optimize` (`{ prompt, candidates?, templateId?, style?, systemPrompt? }`) answers
`{ candidates: string[], errors: string[], optimized: string | null }`; `GET|PUT|DELETE /api/config`
and `GET /api/models` serve the settings and the model catalog. Routes live under
`/@dsh-external/ui-prompt-optimizer/api` on the shared webServer; the Desktop shell proxies the
same routes through `dsh-app://app` with its signed cookie.

## Development

```bash
npm install        # pinned to DSH 0.4.0-rc.1 (dsh-llm / dsh-storage-domain 0.4.0-rc.1, React 19)
npm run typecheck  # host (tsc) + client (tsc)
npm run build      # declarations, self-contained host bundle, client bundle
```

| File | Role |
|---|---|
| `src/shared.ts` | shared settings contract, defaults, style presets, system-prompt assembly |
| `src/index.ts` | Host half: settings storage, model catalog, candidate generation |
| `src/client/index.ts` | button, preview panel, themed styles |
| `src/client/settings.ts` | settings page |
| `src/client/api.ts` | typed Host API client |

The plugins page shows `meta.title` / `meta.description` from `locale/en.json` / `locale/zh.json`
(picked by the interface language) and the root `icon.svg` declared by `package.json`'s `icon`;
the icon follows the 36×36 blue-gradient style of DSH's built-in and experimental plugin icons.

Compatibility: DSH `0.4.0-rc.1` (verified); the `webServer`/`llm`/`storageDomain`/`agentDefaultModel`
services and the composer/settings slots follow the 0.4.0-rc.1 contracts.
