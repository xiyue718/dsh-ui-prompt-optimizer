/**
 * @dsh-external/ui-prompt-optimizer — settings section.
 * Renders the optimization model, system prompt, style, templates, and
 * generation limits for the `settings.section` seat, loading and saving them
 * through the plugin's own Host API. The durable document lives on the Host;
 * this page keeps a browser mirror only so the form paints the last known
 * values immediately.
 */
import React, { useEffect, useState } from 'react'
import { ApiError, fetchConfig, fetchModels, resetConfig, saveConfig, type ConfigResponse, type ModelOption, type ProviderOption, type SelectionInfo } from './api.ts'
import { DEFAULT_CONFIG, LIMITS, STYLE_PRESETS, type ModelRef, type PromptOptimizerConfig, type PromptTemplate } from '../shared.ts'

/** Browser mirror key of the Host-owned settings document. */
export const CACHE_KEY = 'dsh-external/ui-prompt-optimizer/config'

/** What each reasoning level costs in latency and buys in quality. */
const EFFORT_HELP: Record<string, string> = {
  off: '不发送思考参数，由服务商自行决定：最快、最省 token，复杂提示词的改写质量可能下降。',
  minimal: '最小推理量：几乎不影响响应速度，适合把一句话说清楚。',
  low: '低强度：响应快、成本低，适合简短或结构简单的提示词。',
  medium: '中强度：速度与质量均衡，日常提示词的首选。',
  high: '高强度：先推理再改写，质量更好，但延迟与 token 消耗明显上升。',
  xhigh: '超高强度：适合多约束、长上下文的复杂提示词，代价进一步上升。',
  max: '最高强度：模型投入最多推理，质量上限最高，也最慢、最贵。',
}

const FOLLOW_LABEL = '跟随模型默认'

/** One selectable reasoning level. */
interface EffortChoice {
  id: string | null
  name: string
  help: string
}

function helpOf(effort: { id: string; description?: string }): string {
  return EFFORT_HELP[effort.id] ?? effort.description ?? '该档位由模型提供。'
}

/** The route the current draft settings would run on. */
function effectiveRef(config: PromptOptimizerConfig, selection: SelectionInfo): ModelRef | undefined {
  if (config.model !== null) return config.model
  return selection === null ? undefined : { provider: selection.provider, model: selection.model }
}

function routeKey(ref: ModelRef): string {
  return `${ref.provider}\u0000${ref.model}`
}

function findModel(providers: ProviderOption[], ref: ModelRef | undefined): { provider: ProviderOption; model: ModelOption } | undefined {
  if (ref === undefined) return undefined
  const provider = providers.find(entry => entry.id === ref.provider)
  const model = provider?.models.find(entry => entry.id === ref.model)
  return provider === undefined || model === undefined ? undefined : { provider, model }
}

function readCache(): PromptOptimizerConfig | undefined {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY)
    if (raw === null) return undefined
    const parsed = JSON.parse(raw) as PromptOptimizerConfig
    return typeof parsed === 'object' && parsed !== null ? { ...DEFAULT_CONFIG, ...parsed } : undefined
  } catch {
    // A blocked or unreadable store only costs the first-paint shortcut.
    return undefined
  }
}

function writeCache(config: PromptOptimizerConfig): void {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(config))
  } catch {
    // The Host document remains authoritative when the mirror cannot be written.
  }
}

function newTemplateId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `t-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

type Status = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; text: string } | { kind: 'failed'; text: string }

/**
 * The prompt-optimizer settings page.
 * @returns the section markup.
 */
export function PromptOptimizerSection(): React.ReactElement {
  const [loading, setLoading] = useState(true)
  const [storage, setStorage] = useState(true)
  const [providers, setProviders] = useState<ProviderOption[]>([])
  const [selection, setSelection] = useState<SelectionInfo>(null)
  const [saved, setSaved] = useState<PromptOptimizerConfig>(() => readCache() ?? { ...DEFAULT_CONFIG })
  const [config, setConfig] = useState<PromptOptimizerConfig>(() => readCache() ?? { ...DEFAULT_CONFIG })
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    let live = true
    const controller = new AbortController()
    const load = async (): Promise<void> => {
      try {
        const [configResponse, modelsResponse] = await Promise.all([
          fetchConfig(controller.signal),
          fetchModels(controller.signal).catch(() => ({ providers: [] as ProviderOption[] })),
        ])
        if (!live) return
        setProviders(modelsResponse.providers)
        setSelection(configResponse.selection)
        setStorage(configResponse.storage !== false)
        setSaved(configResponse.config)
        setConfig(configResponse.config)
        writeCache(configResponse.config)
        setError(undefined)
      } catch (failure) {
        if (!live || controller.signal.aborted) return
        setError(failure instanceof ApiError ? failure.message : String(failure))
      } finally {
        if (live) setLoading(false)
      }
    }
    void load()
    return () => {
      live = false
      controller.abort()
    }
  }, [])

  useEffect(() => {
    if (status.kind !== 'saved' && status.kind !== 'failed') return
    const timer = window.setTimeout(() => setStatus({ kind: 'idle' }), 3000)
    return () => window.clearTimeout(timer)
  }, [status])

  const effective = effectiveRef(config, selection)
  const resolved = findModel(providers, effective)
  const levels: EffortChoice[] = [
    {
      id: null,
      name: FOLLOW_LABEL,
      help: resolved?.model.defaultEffort === undefined
        ? '不指定思考参数，由服务商决定；模型没有声明默认档时等同于不发送。'
        : `使用 ${resolved.provider.name}/${resolved.model.name} 声明的默认档：${resolved.model.defaultEffort}。`,
    },
    ...(resolved?.model.efforts ?? []).map(effort => ({ id: effort.id, name: effort.name, help: helpOf(effort) })),
  ]
  const activeLevel = levels.find(level => level.id === config.reasoningEffort) ?? levels[0]
  const dirty = JSON.stringify(config) !== JSON.stringify(saved)
  const currentModelLabel = resolved === undefined
    ? (effective === undefined ? '未配置任何默认模型' : `${effective.provider}/${effective.model}`)
    : `${resolved.provider.name} · ${resolved.model.name}`

  const save = async (): Promise<void> => {
    setStatus({ kind: 'saving' })
    try {
      const body = await saveConfig(config)
      setSaved(body.config)
      setConfig(body.config)
      writeCache(body.config)
      setStatus({ kind: 'saved', text: '设置已保存' })
    } catch (failure) {
      setStatus({ kind: 'failed', text: failure instanceof ApiError ? failure.message : String(failure) })
    }
  }

  const reset = async (): Promise<void> => {
    setStatus({ kind: 'saving' })
    try {
      const body = await resetConfig()
      setSaved(body.config)
      setConfig(body.config)
      writeCache(body.config)
      setStatus({ kind: 'saved', text: '已恢复默认设置' })
    } catch (failure) {
      setStatus({ kind: 'failed', text: failure instanceof ApiError ? failure.message : String(failure) })
    }
  }

  // Switching models drops an effort the new route does not offer, so the page
  // never submits a level the host would refuse.
  const onModelChange = (value: string): void => {
    const nextModel: ModelRef | null = value === ''
      ? null
      : (() => {
        const [provider, model] = value.split('\u0000')
        return { provider, model }
      })()
    const nextRef = nextModel ?? (selection === null ? undefined : { provider: selection.provider, model: selection.model })
    const supported = findModel(providers, nextRef)?.model.efforts.map(effort => effort.id) ?? []
    const kept = config.reasoningEffort !== null && supported.includes(config.reasoningEffort)
      ? config.reasoningEffort
      : null
    setConfig({ ...config, model: nextModel, reasoningEffort: kept })
  }

  const patchTemplate = (id: string, patch: Partial<PromptTemplate>): void => {
    setConfig({
      ...config,
      templates: config.templates.map(template => (template.id === id ? { ...template, ...patch } : template)),
    })
  }

  const addTemplate = (): void => {
    if (config.templates.length >= LIMITS.maxTemplates) return
    setConfig({
      ...config,
      templates: [...config.templates, { id: newTemplateId(), name: '', instruction: '' }],
    })
  }

  const removeTemplate = (id: string): void => {
    setConfig({ ...config, templates: config.templates.filter(template => template.id !== id) })
  }

  return React.createElement(
    'div',
    { className: 'dspo' },
    React.createElement('h2', { className: 'dspo-title' }, '提示词优化'),
    React.createElement('p', { className: 'dspo-intro' },
      '配置「优化提示词」按钮使用的模型、系统提示词与生成方式。设置保存在部署侧，作用于所有会话与浏览器。'),

    loading ? React.createElement('p', { className: 'dspo-loading' }, '正在加载设置…') : null,
    error === undefined ? null : React.createElement('p', { className: 'dspo-error', role: 'alert' }, error),
    !storage && !loading
      ? React.createElement('p', { className: 'dspo-error' }, '此部署未挂载存储服务，设置只能读取，无法保存。')
      : null,

    React.createElement(
      'section',
      { className: 'dspo-group' },
      React.createElement('div', { className: 'dspo-group-head' },
        React.createElement('h3', { className: 'dspo-group-title' }, '优化模型'),
        React.createElement('p', { className: 'dspo-group-desc' }, '选择执行提示词改写的模型。默认跟随「模型选择」里的默认模型。'),
      ),
      React.createElement('label', { className: 'dspo-field' },
        React.createElement('span', { className: 'dspo-label' }, '模型'),
        React.createElement(
          'select',
          { className: 'dspo-select', value: config.model === null ? '' : routeKey(config.model), onChange: (event: React.ChangeEvent<HTMLSelectElement>) => onModelChange(event.target.value), disabled: loading },
          React.createElement('option', { value: '' }, `跟随默认模型选择${selection === null ? '' : `（${selection.provider}/${selection.model}）`}`),
          providers.map(provider => React.createElement(
            'optgroup',
            { key: provider.id, label: provider.name },
            provider.models.map(model => React.createElement(
              'option',
              { key: routeKey({ provider: provider.id, model: model.id }), value: routeKey({ provider: provider.id, model: model.id }) },
              `${model.name}（${provider.id}/${model.id}）`,
            )),
          )),
        ),
      ),
      React.createElement('p', { className: 'dspo-help' }, `当前使用：${currentModelLabel}`),
      React.createElement(
        'div',
        { className: 'dspo-segmented', role: 'radiogroup', 'aria-label': '思考强度' },
        levels.map(level => React.createElement(
          'button',
          {
            key: level.id ?? 'follow',
            type: 'button',
            role: 'radio',
            'aria-checked': level.id === config.reasoningEffort,
            className: `dspo-seg${level.id === config.reasoningEffort ? ' is-active' : ''}`,
            disabled: loading,
            onClick: () => setConfig({ ...config, reasoningEffort: level.id }),
          },
          level.name,
        )),
      ),
      React.createElement('p', { className: 'dspo-help' }, `${activeLevel.name}：${activeLevel.help}`),
    ),

    React.createElement(
      'section',
      { className: 'dspo-group' },
      React.createElement('div', { className: 'dspo-group-head' },
        React.createElement('h3', { className: 'dspo-group-title' }, '优化提示词'),
        React.createElement('p', { className: 'dspo-group-desc' }, '自定义改写用的系统提示词；留空则使用内置提示词。风格要求会追加在系统提示词之后。'),
      ),
      React.createElement('label', { className: 'dspo-field' },
        React.createElement('span', { className: 'dspo-label' }, '系统提示词（可选）'),
        React.createElement('textarea', {
          className: 'dspo-textarea',
          value: config.systemPrompt ?? '',
          placeholder: '留空使用内置提示词：把提示词改写得更清晰、具体、可执行，只输出结果。',
          maxLength: LIMITS.maxPromptChars,
          disabled: loading,
          onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setConfig({
            ...config,
            systemPrompt: event.target.value === '' ? null : event.target.value,
          }),
        }),
      ),
      React.createElement('p', { className: 'dspo-help' },
        config.systemPrompt === null
          ? '当前使用内置提示词。'
          : `自定义提示词 ${config.systemPrompt.length}/${LIMITS.maxPromptChars} 字。`,
      ),
      React.createElement('label', { className: 'dspo-field' },
        React.createElement('span', { className: 'dspo-label' }, '风格要求（可选）'),
        React.createElement(
          'div',
          { className: 'dspo-segmented' },
          React.createElement(
            'button',
            {
              type: 'button',
              className: `dspo-seg${config.style === null ? ' is-active' : ''}`,
              disabled: loading,
              onClick: () => setConfig({ ...config, style: null }),
            },
            '无',
          ),
          STYLE_PRESETS.map(preset => React.createElement(
            'button',
            {
              key: preset.id,
              type: 'button',
              className: `dspo-seg${config.style === preset.instruction ? ' is-active' : ''}`,
              disabled: loading,
              onClick: () => setConfig({ ...config, style: preset.instruction }),
            },
            preset.label,
          )),
        ),
        React.createElement('textarea', {
          className: 'dspo-textarea',
          value: config.style ?? '',
          placeholder: '选择上方预设可快速填入，也可以直接写出你想要的改写风格。',
          maxLength: LIMITS.maxStyleChars,
          disabled: loading,
          onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setConfig({
            ...config,
            style: event.target.value === '' ? null : event.target.value,
          }),
        }),
      ),
    ),

    React.createElement(
      'section',
      { className: 'dspo-group' },
      React.createElement('div', { className: 'dspo-group-head' },
        React.createElement('h3', { className: 'dspo-group-title' }, '提示词模板'),
        React.createElement('p', { className: 'dspo-group-desc' }, '把常用的改写要求存成模板，在优化预览里一键选用。'),
      ),
      config.templates.map(template => React.createElement(
        'div',
        { key: template.id, className: 'dspo-template-row' },
        React.createElement('input', {
          className: 'dspo-input',
          value: template.name,
          placeholder: '模板名称',
          maxLength: LIMITS.maxTemplateNameChars,
          disabled: loading,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => patchTemplate(template.id, { name: event.target.value }),
        }),
        React.createElement('textarea', {
          className: 'dspo-textarea',
          value: template.instruction,
          placeholder: '改写要求，例如：输出英文版；或：按 STAR 法则重写。',
          maxLength: LIMITS.maxPromptChars,
          disabled: loading,
          onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => patchTemplate(template.id, { instruction: event.target.value }),
        }),
        React.createElement(
          'button',
          { type: 'button', className: 'dspo-btn dspo-btn-quiet', disabled: loading, onClick: () => removeTemplate(template.id) },
          '删除',
        ),
      )),
      React.createElement(
        'div',
        { className: 'dspo-actions' },
        React.createElement(
          'button',
          {
            type: 'button',
            className: 'dspo-btn',
            disabled: loading || config.templates.length >= LIMITS.maxTemplates,
            onClick: addTemplate,
          },
          '添加模板',
        ),
        React.createElement('span', { className: 'dspo-help' }, `${config.templates.length}/${LIMITS.maxTemplates} 个模板`),
      ),
    ),

    React.createElement(
      'section',
      { className: 'dspo-group' },
      React.createElement('div', { className: 'dspo-group-head' },
        React.createElement('h3', { className: 'dspo-group-title' }, '生成设置'),
        React.createElement('p', { className: 'dspo-group-desc' }, '一次优化生成几个候选版本、同时发出几个请求，以及单个候选的生成时限。'),
      ),
      React.createElement(
        'div',
        { className: 'dspo-actions' },
        React.createElement('label', { className: 'dspo-field' },
          React.createElement('span', { className: 'dspo-label' }, '候选版本数'),
          React.createElement(
            'select',
            {
              className: 'dspo-select',
              value: String(config.candidateCount),
              disabled: loading,
              onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setConfig({ ...config, candidateCount: Number(event.target.value) }),
            },
            Array.from({ length: LIMITS.maxCandidates }, (_, index) => index + 1).map(count =>
              React.createElement('option', { key: count, value: String(count) }, `${count} 个`)),
          ),
        ),
        React.createElement('label', { className: 'dspo-field' },
          React.createElement('span', { className: 'dspo-label' }, '并发请求数'),
          React.createElement(
            'select',
            {
              className: 'dspo-select',
              value: String(config.concurrency),
              disabled: loading,
              onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setConfig({ ...config, concurrency: Number(event.target.value) }),
            },
            Array.from({ length: LIMITS.maxConcurrency }, (_, index) => index + 1).map(count =>
              React.createElement('option', { key: count, value: String(count) }, `${count} 路`)),
          ),
        ),
        React.createElement('label', { className: 'dspo-field' },
          React.createElement('span', { className: 'dspo-label' }, '单个候选超时（秒）'),
          React.createElement('input', {
            className: 'dspo-input',
            type: 'number',
            min: LIMITS.minTimeoutMs / 1000,
            max: LIMITS.maxTimeoutMs / 1000,
            step: 5,
            value: String(config.timeoutMs / 1000),
            disabled: loading,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
              const seconds = Number(event.target.value)
              if (!Number.isFinite(seconds)) return
              setConfig({ ...config, timeoutMs: Math.round(seconds * 1000) })
            },
          }),
        ),
      ),
      React.createElement('p', { className: 'dspo-help' },
        `超时后的候选会以失败计，其余候选照常返回；范围 ${LIMITS.minTimeoutMs / 1000}-${LIMITS.maxTimeoutMs / 1000} 秒。`),
    ),

    React.createElement(
      'div',
      { className: 'dspo-actions' },
      React.createElement('button', { type: 'button', className: 'dspo-btn is-primary', onClick: () => void save(), disabled: loading || !storage || status.kind === 'saving' || !dirty }, status.kind === 'saving' ? '保存中…' : '保存设置'),
      React.createElement('button', { type: 'button', className: 'dspo-btn', onClick: () => void reset(), disabled: loading || !storage || status.kind === 'saving' }, '恢复默认'),
      status.kind === 'saved' ? React.createElement('span', { className: 'dspo-toast is-ok' }, status.text) : null,
      status.kind === 'failed' ? React.createElement('span', { className: 'dspo-toast is-bad' }, status.text) : null,
    ),
  )
}
