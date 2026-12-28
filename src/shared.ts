/**
 * @dsh-external/ui-prompt-optimizer — shared contract.
 * The settings document, its defaults, the style presets, and the system-prompt
 * assembly both halves agree on. The Host owns validation; the browser half
 * mirrors these types and never invents values of its own.
 */

/** One explicit provider/model route. */
export interface ModelRef {
  /** Provider route key. */
  provider: string
  /** Provider-owned model id. */
  model: string
}

/** One named optimization instruction a person can select per run. */
export interface PromptTemplate {
  /** Stable key of the template. */
  id: string
  /** Display name. */
  name: string
  /** Instruction appended to the system prompt when the template is selected. */
  instruction: string
}

/**
 * The settings document of the optimizer.
 * Every field carries a Host-validated default: `null` model follows the live
 * default-model selection, `null` effort keeps the effective model's own default,
 * and `null` system prompt keeps the built-in prompt.
 */
export interface PromptOptimizerConfig {
  /** Optimization route, or `null` to follow the default model selection. */
  model: ModelRef | null
  /** Reasoning effort id, or `null` to follow the effective model's default. */
  reasoningEffort: string | null
  /** Full system-prompt override, or `null` for the built-in prompt. */
  systemPrompt: string | null
  /** Style directive appended to the effective system prompt, or `null`. */
  style: string | null
  /** Named instruction templates offered per optimization run. */
  templates: PromptTemplate[]
  /** How many candidate rewrites one run generates (1-8). */
  candidateCount: number
  /** How many candidates generate at once (1-8). */
  concurrency: number
  /** Per-candidate generation deadline in milliseconds. */
  timeoutMs: number
}

/** What the deployment serves before anyone saves a choice. */
export const DEFAULT_CONFIG: PromptOptimizerConfig = {
  model: null,
  reasoningEffort: null,
  systemPrompt: null,
  style: null,
  templates: [],
  candidateCount: 2,
  concurrency: 2,
  timeoutMs: 60_000,
}

/** Limits the Host enforces on the settings document and one optimize call. */
export const LIMITS = {
  /** Longest custom system prompt or template instruction. */
  maxPromptChars: 4000,
  /** Longest style directive. */
  maxStyleChars: 2000,
  /** Longest template display name. */
  maxTemplateNameChars: 60,
  /** Most stored templates. */
  maxTemplates: 20,
  /** Candidate rewrites one run may request. */
  minCandidates: 1,
  maxCandidates: 8,
  /** Candidates generating at once. */
  minConcurrency: 1,
  maxConcurrency: 8,
  /** Per-candidate deadline bounds. */
  minTimeoutMs: 5_000,
  maxTimeoutMs: 300_000,
} as const

/** One selectable style quick-fill offered by the settings page and the preview. */
export interface StylePreset {
  /** Stable preset id, also the style directive it fills. */
  id: string
  /** Button label. */
  label: string
  /** The style directive the preset fills in. */
  instruction: string
}

/** Style quick-fills; choosing one writes its instruction into `config.style`. */
export const STYLE_PRESETS: StylePreset[] = [
  {
    id: 'concise',
    label: '简洁',
    instruction: '改写得简洁直接，去掉冗余表述，保留全部关键信息。',
  },
  {
    id: 'detailed',
    label: '详细',
    instruction: '改写得更完整具体：补全缺失的上下文、约束与期望输出形式。',
  },
  {
    id: 'structured',
    label: '结构化',
    instruction: '按「目标 / 背景 / 要求 / 输出格式」分段组织，使用列表或小标题。',
  },
  {
    id: 'polite',
    label: '委婉礼貌',
    instruction: '语气委婉礼貌，可使用敬语与客气表达，但不改变任务本身。',
  },
  {
    id: 'keep-voice',
    label: '保留原风格',
    instruction: '保持原文的语气、人称与用词风格，只修正含糊与歧义处。',
  },
]

/** The built-in optimization system prompt. */
export const DEFAULT_SYSTEM_PROMPT = [
  '你是一个提示词优化助手。',
  '请把用户给出的提示词改写得更清晰、具体、可执行，保留原意。',
  '只输出优化后的提示词本身，不要解释，不要加前缀，不要用代码块包裹。',
].join('\n')

/**
 * Assemble the system prompt of one optimization run.
 * @param config - Saved settings; `systemPrompt` overrides the built-in prompt.
 * @param overrides - Per-run replacement of the style directive or template instruction.
 * @returns The complete system prompt text sent to the model.
 */
export function buildSystemPrompt(
  config: Pick<PromptOptimizerConfig, 'systemPrompt' | 'style'>,
  overrides: { style?: string | null; instruction?: string | null } = {},
): string {
  const base = config.systemPrompt ?? DEFAULT_SYSTEM_PROMPT
  const style = overrides.style === undefined ? config.style : overrides.style
  const parts = [base]
  if (style !== null && style.trim() !== '') parts.push(`风格要求：${style.trim()}`)
  const instruction = overrides.instruction ?? null
  if (instruction !== null && instruction.trim() !== '') parts.push(`额外要求：${instruction.trim()}`)
  return parts.join('\n\n')
}

/** The request body of `POST /api/optimize`. */
export interface OptimizeRequest {
  /** The unsent draft to rewrite. */
  prompt: string
  /** Candidate count for this run; omitted uses `config.candidateCount`. */
  candidates?: number
  /** Template selected for this run; `null` uses no template. */
  templateId?: string | null
  /** Style directive override for this run; `null` clears the saved style. */
  style?: string | null
  /** Full system-prompt override for this run. */
  systemPrompt?: string | null
}

/** The success body of `POST /api/optimize`; a run may yield partial failures. */
export interface OptimizeResponse {
  /** Rewritten candidates in request order. */
  candidates: string[]
  /** Failure message per lost candidate slot, in request order. */
  errors: string[]
  /** The first candidate, kept for callers that want a single rewrite. */
  optimized: string | null
}
