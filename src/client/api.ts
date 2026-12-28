/**
 * @dsh-external/ui-prompt-optimizer — browser API client.
 * Typed access to this plugin's Host routes with one error type, so every
 * surface reports failures the same way and no caller parses error bodies twice.
 */
import type {
  ModelRef,
  OptimizeRequest,
  OptimizeResponse,
  PromptOptimizerConfig,
} from '../shared.ts'

/** Base prefix of every Host route this plugin serves. */
export const API_PREFIX = '/@dsh-external/ui-prompt-optimizer/api'

/** The live default-model selection the Host reports, absent when none is set. */
export type SelectionInfo = (ModelRef & { reasoningEffort?: string }) | null

/** The body of `GET /api/config`. */
export interface ConfigResponse {
  config: PromptOptimizerConfig
  defaults: PromptOptimizerConfig
  selection: SelectionInfo
  storage: boolean
}

/** One selectable reasoning level of one model. */
export interface EffortOption {
  id: string
  name: string
  description?: string
}

/** One selectable model of one provider route. */
export interface ModelOption {
  id: string
  name: string
  description?: string
  efforts: EffortOption[]
  defaultEffort?: string
}

/** One provider route with the models it serves. */
export interface ProviderOption {
  id: string
  name: string
  models: ModelOption[]
}

/** A refused or failed Host call, carrying the message a person reads. */
export class ApiError extends Error {
  /** HTTP status, or `0` when the request never reached the Host. */
  readonly status: number

  /**
   * @param status - HTTP status, or `0` for transport failures and timeouts.
   * @param message - The refusal text to show.
   */
  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

/** Parse one response body, surfacing the Host's own error text when present. */
async function readError(response: Response): Promise<string> {
  try {
    const body = await response.json() as { error?: unknown }
    if (typeof body.error === 'string' && body.error !== '') return body.error
  } catch {
    // A non-JSON body falls back to the status text below.
  }
  return `请求失败（HTTP ${response.status}）`
}

/**
 * Call one Host route and parse its JSON body.
 * @param path - Route path under {@link API_PREFIX}.
 * @param init - Fetch options; `signal` cancels the call.
 * @returns The parsed body.
 * @throws ApiError when the Host refuses, the transport fails, or the body is not JSON.
 */
async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API_PREFIX}${path}`, {
      ...init,
      ...signal === undefined ? {} : { signal },
    })
  } catch (error) {
    if (signal?.aborted === true) throw new ApiError(0, '已取消')
    throw new ApiError(0, `无法连接本机服务：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new ApiError(response.status, await readError(response))
  try {
    return await response.json() as T
  } catch {
    throw new ApiError(response.status, '服务返回了无法解析的内容')
  }
}

/** Load the saved settings, the defaults, and the live model selection. */
export function fetchConfig(signal?: AbortSignal): Promise<ConfigResponse> {
  return request<ConfigResponse>('/config', {}, signal)
}

/** Load every selectable provider, model, and reasoning effort. */
export function fetchModels(signal?: AbortSignal): Promise<{ providers: ProviderOption[] }> {
  return request<{ providers: ProviderOption[] }>('/models', {}, signal)
}

/** Persist the settings document; the Host echoes the accepted document. */
export function saveConfig(config: PromptOptimizerConfig): Promise<{ config: PromptOptimizerConfig }> {
  return request<{ config: PromptOptimizerConfig }>('/config', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(config),
  })
}

/** Restore the default settings document. */
export function resetConfig(): Promise<{ config: PromptOptimizerConfig }> {
  return request<{ config: PromptOptimizerConfig }>('/config', { method: 'DELETE' })
}

/** Generate candidate rewrites of one draft. */
export function optimize(body: OptimizeRequest, signal?: AbortSignal): Promise<OptimizeResponse> {
  return request<OptimizeResponse>('/optimize', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, signal)
}
