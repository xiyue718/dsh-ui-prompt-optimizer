/**
 * @dsh-external/ui-prompt-optimizer — host half.
 * Owns this deployment's optimization settings behind
 * `GET|PUT|DELETE /@dsh-external/ui-prompt-optimizer/api/config`, offers the
 * selectable models and their reasoning efforts at `/api/models`, and rewrites
 * the unsent draft at `/api/optimize` into one or more candidates. One run
 * generates its candidates through a bounded parallel pool with a per-candidate
 * deadline, and aborts every in-flight generation when the caller disconnects.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import {
  buildSystemPrompt,
  DEFAULT_CONFIG,
  LIMITS,
  type OptimizeRequest,
  type OptimizeResponse,
  type PromptOptimizerConfig,
  type PromptTemplate,
} from './shared.ts'

export const name = '@dsh-external/ui-prompt-optimizer'
export const inject = ['webServer', 'llm', 'agentDefaultModel', 'storageDomain']

const API_PREFIX = '/@dsh-external/ui-prompt-optimizer/api'
const CONFIG_PATH = `${API_PREFIX}/config`
const MODELS_PATH = `${API_PREFIX}/models`
const OPTIMIZE_PATH = `${API_PREFIX}/optimize`

/** Row key of the single settings document in the `config` table. */
const CONFIG_ROW = 'default'

/** One explicit provider/model route. */
const modelRefSchema = z.object({ provider: z.string(), model: z.string() })

/** One named instruction template; every field is bounded by {@link LIMITS}. */
const templateSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(LIMITS.maxTemplateNameChars),
  instruction: z.string().min(1).max(LIMITS.maxPromptChars),
})

/**
 * Deployment settings of the optimizer. Every field defaults, so a document
 * written by an older release still parses and keeps its saved choices.
 */
export const configSchema = z.object({
  /** Optimization route, or `null` to follow the default model selection. */
  model: modelRefSchema.nullable().default(null),
  /** Reasoning effort id, or `null` to follow the effective model's default. */
  reasoningEffort: z.string().nullable().default(null),
  /** Full system-prompt override, or `null` for the built-in prompt. */
  systemPrompt: z.string().max(LIMITS.maxPromptChars).nullable().default(null),
  /** Style directive appended to the effective system prompt, or `null`. */
  style: z.string().max(LIMITS.maxStyleChars).nullable().default(null),
  /** Named instruction templates offered per run. */
  templates: z.array(templateSchema).max(LIMITS.maxTemplates).default([]),
  /** Candidate rewrites one run generates. */
  candidateCount: z.number().int().min(LIMITS.minCandidates).max(LIMITS.maxCandidates).default(DEFAULT_CONFIG.candidateCount),
  /** Candidates generating at once. */
  concurrency: z.number().int().min(LIMITS.minConcurrency).max(LIMITS.maxConcurrency).default(DEFAULT_CONFIG.concurrency),
  /** Per-candidate generation deadline in milliseconds. */
  timeoutMs: z.number().int().min(LIMITS.minTimeoutMs).max(LIMITS.maxTimeoutMs).default(DEFAULT_CONFIG.timeoutMs),
})
export type HostPromptOptimizerConfig = z.infer<typeof configSchema>

/**
 * Persistence identity: domain `dsh_external_prompt_optimizer`, table `config`,
 * single row keyed `default`. Version 1 predates the prompt fields; their schema
 * defaults keep that document readable, so the version stays.
 */
const DOMAIN_SPEC = defineDomain({
  name: 'dsh_external_prompt_optimizer',
  version: 1,
  tables: { config: domainTable<string, HostPromptOptimizerConfig>(configSchema) },
})

/** One selectable reasoning level of one model. */
interface EffortOption {
  id: string
  name: string
  description?: string
}

/** One selectable model of one provider route. */
interface ModelOption {
  id: string
  name: string
  description?: string
  efforts: EffortOption[]
  defaultEffort?: string
}

/** One provider route with the models it currently serves. */
interface ProviderOption {
  id: string
  name: string
  models: ModelOption[]
}

/** The live default model selection, absent when none is configured. */
interface Selection {
  provider: string
  model: string
  reasoningEffort?: string
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (chunk: Buffer | string) => { data += chunk })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The live default model selection the profile boots fresh agents with. */
function currentSelection(ctx: Context): Selection | undefined {
  const selection = (ctx as any).agentDefaultModel?.currentSelection?.()
  if (typeof selection?.provider !== 'string' || selection.provider === '') return undefined
  if (typeof selection?.model !== 'string' || selection.model === '') return undefined
  return {
    provider: selection.provider,
    model: selection.model,
    ...typeof selection.reasoningEffort === 'string' && selection.reasoningEffort !== ''
      ? { reasoningEffort: selection.reasoningEffort }
      : {},
  }
}

/** Resolve one route's model metadata; unknown routes answer `undefined`. */
async function resolveModelInfo(ctx: Context, provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo | undefined> {
  try {
    return await (ctx as any).llm.resolveModelInfo(provider, model, signal)
  } catch {
    return undefined
  }
}

/** Every registered route with the models it serves and each model's efforts. */
async function listProviders(ctx: Context): Promise<ProviderOption[]> {
  const providers: ProviderOption[] = []
  for (const provider of (ctx as any).llm.listProviders() as { id: string; name: string }[]) {
    let models: LlmModelInfo[]
    try {
      models = await (ctx as any).llm.listModels(provider.id)
    } catch {
      // A route whose catalog cannot be read offers no choices instead of failing the page.
      continue
    }
    const options: ModelOption[] = []
    for (const model of models) {
      const info = await resolveModelInfo(ctx, provider.id, model.id)
      const reasoning = info?.reasoning
      options.push({
        id: model.id,
        name: model.name,
        ...model.description === undefined ? {} : { description: model.description },
        efforts: (reasoning?.efforts ?? []).map(effort => ({
          id: String(effort.id),
          name: effort.name,
          ...effort.description === undefined ? {} : { description: effort.description },
        })),
        ...reasoning?.defaultEffort === undefined ? {} : { defaultEffort: String(reasoning.defaultEffort) },
      })
    }
    providers.push({ id: provider.id, name: provider.name, models: options })
  }
  return providers
}

/** The route and effort one optimization run uses, before validation. */
interface EffectiveRoute {
  provider: string
  model: string
  effort?: string
}

/** Resolve the saved settings onto the route this call runs, or `undefined` without a model. */
function effectiveRoute(config: PromptOptimizerConfig, selection: Selection | undefined): EffectiveRoute | undefined {
  const target = config.model ?? (selection === undefined ? undefined : { provider: selection.provider, model: selection.model })
  if (target === undefined) return undefined
  // A saved effort belongs to the saved model; following the default selection
  // also follows that selection's own effort unless one is saved here.
  const effort = config.reasoningEffort
    ?? (config.model === null ? selection?.reasoningEffort : undefined)
  return { provider: target.provider, model: target.model, ...effort === undefined ? {} : { effort } }
}

/** Read the persisted settings, falling back to defaults for an absent or unreadable row. */
function readConfig(domain: any): PromptOptimizerConfig {
  if (domain === undefined) return { ...DEFAULT_CONFIG }
  let stored: unknown
  try {
    stored = domain.table('config').get(CONFIG_ROW)
  } catch {
    return { ...DEFAULT_CONFIG }
  }
  const parsed = configSchema.safeParse(stored)
  return parsed.success ? parsed.data : { ...DEFAULT_CONFIG }
}

/** Persist one settings document. */
async function writeConfig(domain: any, config: HostPromptOptimizerConfig): Promise<void> {
  await domain.table('config').put(CONFIG_ROW, config)
}

/**
 * Validate one submitted settings document against the live model catalog.
 * @param ctx - Host context owning the LLM service.
 * @param body - Parsed request body.
 * @returns The accepted settings, or the refusal a person reads.
 */
async function validateConfig(ctx: Context, body: unknown): Promise<{ ok: true; config: HostPromptOptimizerConfig } | { ok: false; error: string }> {
  const parsed = configSchema.partial().safeParse(body)
  if (!parsed.success) {
    return { ok: false, error: `settings failed validation: ${parsed.error.issues.map(issue => `${issue.path.join('.') || 'body'} ${issue.message}`).join('; ')}` }
  }
  const candidate = parsed.data

  let model: HostPromptOptimizerConfig['model'] = null
  if (candidate.model !== null && candidate.model !== undefined) {
    if (candidate.model.provider === '' || candidate.model.model === '') {
      return { ok: false, error: 'model must be null or a non-empty { provider, model } object' }
    }
    if (await resolveModelInfo(ctx, candidate.model.provider, candidate.model.model) === undefined) {
      return { ok: false, error: `unknown model route: ${candidate.model.provider}/${candidate.model.model}` }
    }
    model = candidate.model
  }

  const config: HostPromptOptimizerConfig = {
    ...DEFAULT_CONFIG,
    ...candidate,
    model,
    templates: (candidate.templates ?? []).map((template): PromptTemplate => ({
      id: template.id,
      name: template.name.trim(),
      instruction: template.instruction.trim(),
    })),
    systemPrompt: candidate.systemPrompt ?? null,
    style: candidate.style ?? null,
    reasoningEffort: candidate.reasoningEffort ?? null,
  }
  if (config.templates.some(template => template.name === '' || template.instruction === '')) {
    return { ok: false, error: 'every template needs a name and an instruction' }
  }
  const templateIds = config.templates.map(template => template.id)
  if (new Set(templateIds).size !== templateIds.length) {
    return { ok: false, error: 'template ids must be unique' }
  }

  const route = effectiveRoute(config, currentSelection(ctx))
  if (config.reasoningEffort !== null) {
    if (route === undefined) return { ok: false, error: 'no model is available to validate the reasoning effort against' }
    const info = await resolveModelInfo(ctx, route.provider, route.model)
    const allowed = (info?.reasoning?.efforts ?? []).map(effort => String(effort.id))
    if (!allowed.includes(config.reasoningEffort)) {
      return {
        ok: false,
        error: allowed.length === 0
          ? `${route.provider}/${route.model} exposes no reasoning effort`
          : `reasoningEffort must be one of ${allowed.join(', ')} for ${route.provider}/${route.model}`,
      }
    }
  }
  return { ok: true, config }
}

/**
 * Collect one streamed completion into its text.
 * @param stream - The provider's chunk stream.
 * @param failure - Message prefix of a failed or aborted run.
 * @returns The generated text, trimmed.
 */
async function collectText(stream: AsyncIterable<StreamChunk>, failure: string): Promise<string> {
  let text = ''
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'finish') {
      if (chunk.reason.kind === 'error') throw new Error(`${failure}: ${chunk.reason.failure.message}`)
      if (chunk.reason.kind === 'aborted') throw new Error(`${failure}: 生成被中断`)
    }
  }
  const trimmed = text.trim()
  if (trimmed === '') throw new Error(`${failure}: 模型返回了空结果`)
  return trimmed
}

/** The per-run inputs one candidate generation reads. */
interface RunInputs {
  route: EffectiveRoute
  system: string
  prompt: string
  timeoutMs: number
}

/**
 * Generate one candidate under its own deadline.
 * @param ctx - Host context owning the LLM service.
 * @param inputs - Route, assembled system prompt, draft, and deadline.
 * @param signal - Cancels the run when the caller disconnects or the deadline passes.
 * @returns The rewritten candidate text.
 */
async function generateCandidate(ctx: Context, inputs: RunInputs, signal: AbortSignal): Promise<string> {
  const message = createUserMessage({
    content: [{ type: 'text', text: inputs.prompt }],
    source: { kind: 'user' },
  })
  const stream = ctx.llm.stream({
    provider: inputs.route.provider,
    model: inputs.route.model,
    messages: [message],
    system: inputs.system,
    // An explicit effort is sent only when one is configured: a model
    // without reasoning capability rejects any explicit effort.
    ...inputs.route.effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(inputs.route.effort) },
    maxTokens: 2048,
    temperature: 0.9,
    signal,
  })
  return collectText(stream, `候选生成失败（${inputs.timeoutMs / 1000}s 内）`)
}

/**
 * Generate every candidate through a bounded parallel pool.
 * @param count - Candidate slots to fill.
 * @param concurrency - How many generations run at once.
 * @param generate - One candidate generation.
 * @returns The successful texts and the failure message of each lost slot, in slot order.
 */
async function generateCandidates(
  count: number,
  concurrency: number,
  generate: (slot: number) => Promise<string>,
): Promise<{ candidates: string[]; errors: string[] }> {
  const outcomes: ({ ok: true; text: string } | { ok: false; error: string })[] = new Array(count)
  let next = 0
  const workers = Array.from({ length: Math.min(concurrency, count) }, async () => {
    while (next < count) {
      const slot = next
      next += 1
      try {
        outcomes[slot] = { ok: true, text: await generate(slot) }
      } catch (error) {
        outcomes[slot] = { ok: false, error: messageOf(error) }
      }
    }
  })
  await Promise.all(workers)
  const candidates: string[] = []
  const errors: string[] = []
  for (const outcome of outcomes) {
    if (outcome.ok) candidates.push(outcome.text)
    else errors.push(outcome.error)
  }
  return { candidates, errors }
}

/** Parse one optimize request body against the settings it may override. */
function parseOptimizeRequest(body: unknown, config: PromptOptimizerConfig): { ok: true; request: Required<OptimizeRequest> } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'the request body must be a JSON object' }
  const raw = body as Record<string, unknown>
  if (typeof raw.prompt !== 'string' || raw.prompt.trim() === '') return { ok: false, error: 'prompt is required' }

  const candidates = raw.candidates === undefined ? config.candidateCount : raw.candidates
  if (typeof candidates !== 'number' || !Number.isInteger(candidates)
    || candidates < LIMITS.minCandidates || candidates > LIMITS.maxCandidates) {
    return { ok: false, error: `candidates must be an integer between ${LIMITS.minCandidates} and ${LIMITS.maxCandidates}` }
  }

  let templateId: string | null = null
  if (raw.templateId !== undefined && raw.templateId !== null) {
    if (typeof raw.templateId !== 'string') return { ok: false, error: 'templateId must be a string or null' }
    if (!config.templates.some(template => template.id === raw.templateId)) {
      return { ok: false, error: `unknown template: ${raw.templateId}` }
    }
    templateId = raw.templateId
  }

  let style: string | null = config.style
  if (raw.style !== undefined) {
    if (raw.style !== null && typeof raw.style !== 'string') return { ok: false, error: 'style must be a string or null' }
    if (typeof raw.style === 'string' && raw.style.length > LIMITS.maxStyleChars) {
      return { ok: false, error: `style must be at most ${LIMITS.maxStyleChars} characters` }
    }
    style = raw.style as string | null
  }

  let systemPrompt: string | null = config.systemPrompt
  if (raw.systemPrompt !== undefined) {
    if (raw.systemPrompt !== null && typeof raw.systemPrompt !== 'string') return { ok: false, error: 'systemPrompt must be a string or null' }
    if (typeof raw.systemPrompt === 'string' && raw.systemPrompt.length > LIMITS.maxPromptChars) {
      return { ok: false, error: `systemPrompt must be at most ${LIMITS.maxPromptChars} characters` }
    }
    systemPrompt = raw.systemPrompt as string | null
  }

  return {
    ok: true,
    request: {
      prompt: raw.prompt,
      candidates,
      templateId,
      style,
      systemPrompt,
    },
  }
}

export async function apply(ctx: Context): Promise<void> {
  const storageDomain = (ctx as any).storageDomain
  let domain: any
  if (storageDomain !== undefined) {
    try {
      domain = await storageDomain.open(DOMAIN_SPEC)
      ctx.effect(() => () => { void domain?.close?.() }, '@dsh-external/ui-prompt-optimizer: settings domain')
    } catch (error) {
      // Without a storage backend the page still renders; saving reports the failure.
      ctx.logger.warn('ui-prompt-optimizer: settings storage is unavailable, the page runs read-only', error)
      domain = undefined
    }
  }

  ctx.effect(() => (ctx as any).webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      const pathname = new URL(req.url ?? '/', 'http://x').pathname

      if (pathname === CONFIG_PATH && req.method === 'GET') {
        sendJson(res, 200, {
          config: readConfig(domain),
          defaults: { ...DEFAULT_CONFIG },
          selection: currentSelection(ctx) ?? null,
          storage: domain !== undefined,
        })
        return
      }

      if (pathname === MODELS_PATH && req.method === 'GET') {
        try {
          sendJson(res, 200, { providers: await listProviders(ctx) })
        } catch (error) {
          sendJson(res, 500, { error: messageOf(error) })
        }
        return
      }

      if (pathname === CONFIG_PATH && req.method === 'PUT') {
        if (domain === undefined) {
          sendJson(res, 503, { error: 'settings storage is unavailable in this deployment' })
          return
        }
        let body: unknown
        try {
          body = JSON.parse(await readBody(req))
        } catch {
          sendJson(res, 400, { error: 'invalid JSON body' })
          return
        }
        const validated = await validateConfig(ctx, body)
        if (!validated.ok) {
          sendJson(res, 400, { error: validated.error })
          return
        }
        try {
          await writeConfig(domain, validated.config)
          sendJson(res, 200, { ok: true, config: validated.config })
        } catch (error) {
          sendJson(res, 500, { error: messageOf(error) })
        }
        return
      }

      if (pathname === CONFIG_PATH && req.method === 'DELETE') {
        if (domain === undefined) {
          sendJson(res, 503, { error: 'settings storage is unavailable in this deployment' })
          return
        }
        try {
          await writeConfig(domain, { ...DEFAULT_CONFIG })
          sendJson(res, 200, { ok: true, config: { ...DEFAULT_CONFIG } })
        } catch (error) {
          sendJson(res, 500, { error: messageOf(error) })
        }
        return
      }

      if (pathname !== OPTIMIZE_PATH || req.method !== 'POST') {
        sendJson(res, 404, { error: 'not found' })
        return
      }

      let body: unknown
      try {
        body = JSON.parse(await readBody(req))
      } catch {
        sendJson(res, 400, { error: 'invalid JSON body' })
        return
      }
      const config = readConfig(domain)
      const parsed = parseOptimizeRequest(body, config)
      if (!parsed.ok) {
        sendJson(res, 400, { error: parsed.error })
        return
      }
      const route = effectiveRoute(config, currentSelection(ctx))
      if (route === undefined) {
        sendJson(res, 503, { error: 'no default model is configured' })
        return
      }

      // One generation per slot; the caller's disconnect or the per-candidate
      // deadline aborts the pool instead of leaving requests running.
      const controller = new AbortController()
      const timers: ReturnType<typeof setTimeout>[] = []
      const abort = (): void => controller.abort()
      res.on('close', () => {
        if (!res.writableEnded) abort()
      })
      const template = parsed.request.templateId === null
        ? undefined
        : config.templates.find(entry => entry.id === parsed.request.templateId)
      const system = buildSystemPrompt(
        { systemPrompt: parsed.request.systemPrompt, style: parsed.request.style },
        { instruction: template?.instruction ?? null },
      )
      const timeoutSeconds = Math.round(config.timeoutMs / 1000)
      try {
        const { candidates, errors } = await generateCandidates(
          parsed.request.candidates,
          config.concurrency,
          async () => {
            const slot = new AbortController()
            const onAbort = (): void => slot.abort()
            controller.signal.addEventListener('abort', onAbort, { once: true })
            const timer = setTimeout(() => {
              timers.splice(timers.indexOf(timer), 1)
              slot.abort()
            }, config.timeoutMs)
            timers.push(timer)
            try {
              return await generateCandidate(ctx, {
                route,
                system,
                prompt: parsed.request.prompt,
                timeoutMs: config.timeoutMs,
              }, slot.signal)
            } finally {
              clearTimeout(timer)
              controller.signal.removeEventListener('abort', onAbort)
            }
          },
        )
        if (controller.signal.aborted) return
        if (candidates.length === 0) {
          sendJson(res, 502, {
            error: errors.length === 1 ? errors[0] : `全部 ${parsed.request.candidates} 个候选都生成失败`,
            errors,
          })
          return
        }
        const response: OptimizeResponse = {
          candidates,
          errors,
          optimized: candidates[0] ?? null,
        }
        if (errors.length > 0) {
          // Partial success keeps its candidates and names the lost slots.
          ctx.logger.warn(`ui-prompt-optimizer: ${errors.length}/${parsed.request.candidates} candidates failed in ${timeoutSeconds}s`, errors)
        }
        sendJson(res, 200, response)
      } catch (error) {
        if (controller.signal.aborted) return
        // The transport message hides its socket cause; carry it for diagnosis.
        const cause = (error as { cause?: { message?: string } } | null)?.cause?.message
        const message = cause === undefined ? messageOf(error) : `${messageOf(error)} — ${cause}`
        sendJson(res, 500, { error: message })
      } finally {
        for (const timer of timers) clearTimeout(timer)
      }
    },
  }), '@dsh-external/ui-prompt-optimizer: api')
}
