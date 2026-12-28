/**
 * @dsh-external/ui-prompt-optimizer — browser half.
 * Adds an icon button to the composer tool row. Clicking it opens a preview
 * panel that generates one or more candidate rewrites of the unsent draft; the
 * draft changes only when a candidate is explicitly applied. The panel cancels
 * in-flight generations on dismissal, and every failure is shown in place.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PromptOptimizerSection } from './settings.ts'
import { ApiError, fetchConfig, optimize } from './api.ts'
import type { PromptTemplate } from '../shared.ts'

export const inject = ['slots']

/** Composer input snapshot a Session-scope slot occupant reads through `useInput`. */
interface ComposerInputSnapshot {
  /** Current unsent draft text. */
  draft: string
  /** Input lifecycle phase; only `plain` submits a whole-draft text prompt. */
  phase: string
}

/** The composer actions a Session-scope slot occupant receives. */
interface ComposerInputActions {
  /**
   * Replace the whole draft with plain text.
   * @param text - The replacement draft.
   */
  setDraft(text: string): void
}

/** Body-mounted overlay container this slot's standard kit provides. */
type DocumentPortalComponent = React.ComponentType<React.PropsWithChildren<object>>

/** Props this slot occupant reads; the slot host may omit them off-Session. */
interface ButtonSlotProps {
  /** Standard snapshot hook of the composer input machine. */
  useInput?: (selector: (snapshot: ComposerInputSnapshot) => ComposerInputSnapshot) => ComposerInputSnapshot
  /** Standard composer actions. */
  inputActions?: ComposerInputActions
  /** Standard document portal; fixed overlays render through it, never inside the docked composer. */
  useDocumentPortal?: () => DocumentPortalComponent
}

function Icon({ children, style }: { children?: React.ReactNode; style?: React.CSSProperties }) {
  return React.createElement(
    'svg',
    {
      width: 16,
      height: 16,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
      role: 'img',
      ...style === undefined ? {} : { style },
    },
    children,
  )
}

function OptimizeIcon() {
  return React.createElement(Icon, null,
    React.createElement('path', { d: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z' }),
    React.createElement('path', { d: 'M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z' }),
  )
}

function UndoIcon() {
  return React.createElement(Icon, null,
    React.createElement('path', { d: 'M3 7v6h6' }),
    React.createElement('path', { d: 'M21 17a9 9 0 0 0-15-6.7L3 13' }),
  )
}

function SpinnerIcon() {
  return React.createElement(Icon, { style: { animation: 'dsh-prompt-optimizer-spin 1s linear infinite' } },
    React.createElement('path', { d: 'M21 12a9 9 0 1 1-6.2-8.6' }),
  )
}

function RefreshIcon() {
  return React.createElement(Icon, null,
    React.createElement('path', { d: 'M21 12a9 9 0 1 1-2.6-6.4' }),
    React.createElement('path', { d: 'M21 3v6h-6' }),
  )
}

function CopyIcon() {
  return React.createElement(Icon, null,
    React.createElement('rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }),
    React.createElement('path', { d: 'M5 15V5a2 2 0 0 1 2-2h10' }),
  )
}

function CollapseIcon({ collapsed }: { collapsed: boolean }) {
  return React.createElement(Icon, {
    style: { transform: collapsed ? 'rotate(-90deg)' : 'none', transition: 'transform 0.15s ease' },
  },
    React.createElement('path', { d: 'M6 9l6 6 6-6' }),
  )
}

function CloseIcon() {
  return React.createElement(Icon, null,
    React.createElement('path', { d: 'M6 6l12 12' }),
    React.createElement('path', { d: 'M18 6L6 18' }),
  )
}

/** The distance from the anchor that keeps the panel inside the viewport. */
const PANEL_MARGIN = 8
/** The panel width before the viewport shrinks it. */
const PANEL_WIDTH = 440
/** The smallest panel a resize gesture may produce. */
const MIN_PANEL_WIDTH = 300
/** The shortest panel a resize gesture may produce. */
const MIN_PANEL_HEIGHT = 200
/** Extra milliseconds the browser waits beyond the Host's per-candidate deadline. */
const CLIENT_WATCHDOG_MARGIN = 30_000

/** Where the panel sits relative to its anchor, recomputed while it is open. */
interface PanelRect {
  top: number
  left: number
  width: number
  height: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** Whether the person asked the system to reduce motion; animations then skip. */
function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

/**
 * Place the panel above the anchor when it fits, otherwise below it, clamped
 * into the viewport. The panel measures itself after first paint.
 */
function panelRect(anchor: DOMRect, width: number, height: number): PanelRect {
  const fittedWidth = Math.min(width, window.innerWidth - PANEL_MARGIN * 2)
  const left = Math.min(
    Math.max(PANEL_MARGIN, anchor.right - fittedWidth),
    Math.max(PANEL_MARGIN, window.innerWidth - fittedWidth - PANEL_MARGIN),
  )
  const above = anchor.top - height - PANEL_MARGIN
  const top = above >= PANEL_MARGIN
    ? above
    : Math.min(anchor.bottom + PANEL_MARGIN, Math.max(PANEL_MARGIN, window.innerHeight - height - PANEL_MARGIN))
  return { top, left, width: fittedWidth, height }
}

type PanelPhase = 'loading' | 'ready' | 'error'

/** The preview panel: generates candidates and applies exactly one on request. */
function OptimizePanel(props: {
  draft: string
  anchorEl: HTMLElement
  onApply: (text: string) => void
  onClose: () => void
}): React.ReactElement {
  const { draft, anchorEl, onApply, onClose } = props
  const panelRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const runRef = useRef<AbortController | null>(null)
  const foldAnimRef = useRef<{ bodyFrom: number; topFrom: number; bottom: number } | null>(null)
  const [phase, setPhase] = useState<PanelPhase>('loading')
  const [candidates, setCandidates] = useState<string[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [templates, setTemplates] = useState<PromptTemplate[]>([])
  const [templateId, setTemplateId] = useState<string | null>(null)
  const [candidateCount, setCandidateCount] = useState(2)
  const [timeoutMs, setTimeoutMs] = useState(60_000)
  const [copied, setCopied] = useState<number | null>(null)
  const [generatedFrom, setGeneratedFrom] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  // Once a resize gesture places the panel by hand, later repositioning only
  // keeps it inside the window instead of snapping it back to the anchor.
  const [manual, setManual] = useState(false)
  const [rect, setRect] = useState<PanelRect>(() => panelRect(anchorEl.getBoundingClientRect(), PANEL_WIDTH, 360))

  const reposition = useCallback((height: number) => {
    if (manual) {
      setRect(current => {
        // A hand-placed panel folds and unfolds around its bottom edge: every
        // height change moves the top and never the bottom.
        const bottom = current.top + current.height
        return {
          width: current.width,
          height,
          left: clamp(current.left, PANEL_MARGIN, Math.max(PANEL_MARGIN, window.innerWidth - current.width - PANEL_MARGIN)),
          top: clamp(bottom - height, PANEL_MARGIN, Math.max(PANEL_MARGIN, window.innerHeight - height - PANEL_MARGIN)),
        }
      })
      return
    }
    setRect(panelRect(anchorEl.getBoundingClientRect(), size?.width ?? PANEL_WIDTH, height))
  }, [anchorEl, size, manual])

  /** Fold or unfold, animating the height around the panel's fixed bottom edge. */
  const toggleCollapsed = (): void => {
    const body = bodyRef.current
    const next = !collapsed
    if (body === null || prefersReducedMotion()) {
      setCollapsed(next)
      return
    }
    foldAnimRef.current = {
      bodyFrom: body.getBoundingClientRect().height,
      topFrom: rect.top,
      bottom: rect.top + rect.height,
    }
    setCollapsed(next)
  }

  /** Dismiss the panel after a short leave motion; aborted runs stay aborted. */
  const requestClose = useCallback(() => {
    runRef.current?.abort()
    const panel = panelRef.current
    if (panel === null || prefersReducedMotion()) {
      onClose()
      return
    }
    const leave = panel.animate(
      [{ transform: 'none' }, { transform: 'translateY(6px) scale(0.98)' }],
      { duration: 140, easing: 'ease-in' },
    )
    void leave.finished.then(() => onClose(), () => onClose())
  }, [onClose])

  useLayoutEffect(() => {
    // A folded panel keeps its hand-set width while its height collapses to
    // the title bar, so the resized height applies only while expanded.
    const height = collapsed
      ? panelRef.current?.offsetHeight ?? 360
      : size?.height ?? panelRef.current?.offsetHeight ?? 360
    reposition(height)
    const pending = foldAnimRef.current
    foldAnimRef.current = null
    const body = bodyRef.current
    const panel = panelRef.current
    if (pending !== null && body !== null && panel !== null) {
      const bodyTo = body.getBoundingClientRect().height
      const topTo = pending.bottom - panel.getBoundingClientRect().height
      panel.animate([{ top: `${pending.topFrom}px` }, { top: `${topTo}px` }], { duration: 180, easing: 'ease' })
      if (Math.abs(bodyTo - pending.bodyFrom) > 1) {
        body.animate([{ height: `${pending.bodyFrom}px` }, { height: `${bodyTo}px` }], { duration: 180, easing: 'ease' })
      }
    }
  }, [reposition, phase, candidates, errors, collapsed, size])

  useEffect(() => {
    const handler = (): void => { reposition(panelRef.current?.offsetHeight ?? 360) }
    window.addEventListener('resize', handler)
    window.addEventListener('scroll', handler, true)
    return () => {
      window.removeEventListener('resize', handler)
      window.removeEventListener('scroll', handler, true)
    }
  }, [reposition])

  /** Grow or shrink the panel from its corner, keeping it inside the viewport. */
  const startResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const grip = event.currentTarget
    const startWidth = size?.width ?? panelRef.current?.offsetWidth ?? PANEL_WIDTH
    const startHeight = size?.height ?? panelRef.current?.offsetHeight ?? 360
    const startLeft = rect.left
    const startTop = rect.top
    const startX = event.clientX
    const startY = event.clientY
    // A panel already smaller than the preferred minimum keeps its size at the
    // gesture start: clamping up would make it jump the moment the drag begins.
    const minWidth = Math.min(MIN_PANEL_WIDTH, startWidth)
    const minHeight = Math.min(MIN_PANEL_HEIGHT, startHeight)
    grip.setPointerCapture(event.pointerId)
    const onMove = (move: PointerEvent): void => {
      // The top-left grip moves with the pointer while the opposite corner
      // stays put: dragging right or down shrinks, up or left grows.
      const width = clamp(startWidth - (move.clientX - startX), minWidth, window.innerWidth - PANEL_MARGIN * 2)
      const height = clamp(startHeight - (move.clientY - startY), minHeight, window.innerHeight - PANEL_MARGIN * 2)
      const right = startLeft + startWidth
      const bottom = startTop + startHeight
      setSize({ width, height })
      setRect({
        width,
        height,
        left: clamp(right - width, PANEL_MARGIN, Math.max(PANEL_MARGIN, window.innerWidth - width - PANEL_MARGIN)),
        top: clamp(bottom - height, PANEL_MARGIN, Math.max(PANEL_MARGIN, window.innerHeight - height - PANEL_MARGIN)),
      })
      setManual(true)
    }
    const onUp = (): void => {
      grip.releasePointerCapture(event.pointerId)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const run = useCallback(async (selected: string | null, count: number, deadlineMs: number): Promise<void> => {
    runRef.current?.abort()
    const controller = new AbortController()
    runRef.current = controller
    let timedOut = false
    const watchdog = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, deadlineMs + CLIENT_WATCHDOG_MARGIN)
    setPhase('loading')
    setFailure(undefined)
    setErrors([])
    setGeneratedFrom(draft)
    try {
      const body = await optimize({ prompt: draft, candidates: count, templateId: selected }, controller.signal)
      if (controller.signal.aborted) return
      setCandidates(body.candidates)
      setErrors(body.errors)
      setPhase(body.candidates.length === 0 ? 'error' : 'ready')
      if (body.candidates.length === 0) setFailure('没有生成任何候选，请重试')
    } catch (error) {
      if (controller.signal.aborted && !timedOut) return
      setPhase('error')
      setFailure(timedOut
        ? '生成超时，已取消本次请求'
        : error instanceof ApiError ? error.message : String(error))
    } finally {
      clearTimeout(watchdog)
    }
  }, [draft])

  // Load the saved generation settings first, then generate the first batch.
  useEffect(() => {
    let live = true
    const controller = new AbortController()
    void (async () => {
      try {
        const config = await fetchConfig(controller.signal)
        if (!live) return
        setTemplates(config.config.templates)
        setTemplateId(null)
        setCandidateCount(config.config.candidateCount)
        setTimeoutMs(config.config.timeoutMs)
        await run(null, config.config.candidateCount, config.config.timeoutMs)
      } catch (error) {
        if (!live || controller.signal.aborted) return
        setPhase('error')
        setFailure(error instanceof ApiError ? error.message : String(error))
      }
    })()
    return () => {
      live = false
      controller.abort()
      runRef.current?.abort()
    }
    // The first batch runs once per panel; later batches go through 换一批.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      requestClose()
    }
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (target !== null && panelRef.current?.contains(target) === true) return
      if (target !== null && anchorEl.contains(target)) return
      // A click around the panel folds it instead of dismissing the run, so
      // in-flight generation survives and the candidates stay reachable.
      setCollapsed(true)
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('mousedown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('mousedown', onPointerDown, true)
    }
  }, [anchorEl, requestClose])

  const applyCandidate = (text: string): void => {
    runRef.current?.abort()
    onApply(text)
  }

  const copyCandidate = async (text: string, index: number): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(index)
      window.setTimeout(() => setCopied(current => (current === index ? null : current)), 2000)
    } catch {
      setCopied(null)
    }
  }

  return React.createElement(
    'div',
    {
      ref: panelRef,
      className: `dspo-panel${collapsed ? ' is-collapsed' : ''}`,
      role: 'dialog',
      'aria-label': '提示词优化预览',
      style: {
        top: rect.top,
        left: rect.left,
        width: rect.width,
        ...size === null || collapsed ? {} : { height: size.height, maxHeight: 'none' },
      },
    },
    React.createElement(
      'div',
      { className: 'dspo-panel-head' },
      React.createElement('span', { className: 'dspo-panel-title' }, '优化预览'),
      React.createElement(
        'div',
        { className: 'dspo-panel-actions' },
        templates.length === 0 ? null : React.createElement(
          'select',
          {
            className: 'dspo-select dspo-panel-template',
            value: templateId ?? '',
            'aria-label': '优化模板',
            onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
              const next = event.target.value === '' ? null : event.target.value
              setTemplateId(next)
              void run(next, candidateCount, timeoutMs)
            },
          },
          React.createElement('option', { value: '' }, '默认改写'),
          templates.map(template => React.createElement(
            'option',
            { key: template.id, value: template.id },
            template.name,
          )),
        ),
        React.createElement(
          'button',
          {
            type: 'button',
            className: 'dspo-btn dspo-btn-icon',
            disabled: phase === 'loading',
            title: '换一批',
            'aria-label': '换一批',
            onClick: () => { void run(templateId, candidateCount, timeoutMs) },
          },
          React.createElement(RefreshIcon, null),
        ),
        React.createElement(
          'button',
          {
            type: 'button',
            className: 'dspo-btn dspo-btn-icon',
            'aria-label': collapsed ? '展开面板' : '折叠面板',
            'aria-expanded': !collapsed,
            title: collapsed ? '展开面板' : '折叠面板',
            onClick: toggleCollapsed,
          },
          React.createElement(CollapseIcon, { collapsed }),
        ),
        React.createElement(
          'button',
          {
            type: 'button',
            className: 'dspo-btn dspo-btn-icon',
            'aria-label': '关闭',
            title: '关闭',
            onClick: requestClose,
          },
          React.createElement(CloseIcon, null),
        ),
      ),
    ),
    React.createElement(
      'div',
      { ref: bodyRef, className: `dspo-panel-body${collapsed ? ' is-folded' : ''}` },
      phase === 'loading'
        ? React.createElement('div', { className: 'dspo-panel-loading' },
          React.createElement(SpinnerIcon, null),
          `正在生成 ${candidateCount} 个候选…`,
          React.createElement(
            'button',
            {
              type: 'button',
              className: 'dspo-btn dspo-btn-quiet',
              onClick: requestClose,
            },
            '取消',
          ),
        )
        : null,
      failure === undefined ? null : React.createElement('p', { className: 'dspo-error', role: 'alert' }, failure),
      generatedFrom !== null && generatedFrom !== draft
        ? React.createElement('p', { className: 'dspo-help' }, '草稿已被修改，结果基于旧内容；点「换一批」按新草稿重新生成。')
        : null,
      errors.length > 0
        ? React.createElement('p', { className: 'dspo-help' }, `${errors.length} 个候选生成失败：${errors.join('；')}`)
        : null,
      candidates.map((text, index) => React.createElement(
        'article',
        { key: index, className: 'dspo-candidate' },
        React.createElement('p', { className: 'dspo-candidate-text' }, text),
        React.createElement(
          'div',
          { className: 'dspo-candidate-actions' },
          React.createElement(
            'button',
            { type: 'button', className: 'dspo-btn is-primary', onClick: () => applyCandidate(text) },
            '使用此版本',
          ),
          React.createElement(
            'button',
            { type: 'button', className: 'dspo-btn', onClick: () => { void copyCandidate(text, index) } },
            React.createElement(CopyIcon, null),
            copied === index ? '已复制' : '复制',
          ),
        ),
      )),
    ),
    React.createElement('div', {
      className: 'dspo-resize-grip',
      hidden: collapsed,
      title: '拖拽调整面板大小',
      'aria-label': '拖拽调整面板大小',
      onPointerDown: startResize,
    }),
  )
}

/**
 * The composer button and its preview panel.
 * @param props - Slot occupant props; the composer input kit is Session-scoped.
 * @returns The button, plus the panel while it is open.
 */
function PromptOptimizerButton(props: ButtonSlotProps): React.ReactElement {
  const { useInput, inputActions, useDocumentPortal } = props
  // The composer input kit is a Session-scoped standard prop: off-Session the
  // host can hand the occupant a kit without the input hooks.
  const input: ComposerInputSnapshot | undefined = typeof useInput === 'function'
    ? useInput((snapshot: ComposerInputSnapshot) => snapshot)
    : undefined
  // The document portal is a standard prop of this slot; keep one stable hook
  // identity so the fallback never changes between renders.
  const usePortal: () => DocumentPortalComponent | null = typeof useDocumentPortal === 'function'
    ? useDocumentPortal
    : () => null
  const Portal = usePortal()
  const draft = input?.draft ?? ''
  const draftRef = useRef(draft)
  draftRef.current = draft
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [original, setOriginal] = useState('')
  const [applied, setApplied] = useState('')

  // A cleared draft ends any pending undo and closes the panel with it.
  useEffect(() => {
    if (draft.trim() !== '') return
    setOriginal('')
    setApplied('')
    setPanelOpen(false)
  }, [draft])

  const canOptimize = draft.trim() !== '' && input?.phase === 'plain' && typeof inputActions?.setDraft === 'function'
  const canUndo = original !== '' && draft === applied

  const handleClick = (): void => {
    if (canUndo && !panelOpen) {
      inputActions?.setDraft(original)
      setOriginal('')
      setApplied('')
      return
    }
    if (!canOptimize) return
    setPanelOpen(open => !open)
  }

  const handleApply = (text: string): void => {
    if (typeof inputActions?.setDraft !== 'function') return
    setOriginal(draft)
    setApplied(text)
    inputActions.setDraft(text)
    setPanelOpen(false)
  }

  const disabled = !canOptimize && !canUndo
  const label = canUndo && !panelOpen
    ? '撤回优化'
    : panelOpen ? '关闭优化预览' : '优化提示词'
  const hint = canUndo && !panelOpen
    ? '撤回优化'
    : input?.phase !== undefined && input.phase !== 'plain'
      ? '草稿发送中，暂不可优化'
      : draft.trim() === '' ? '先输入要优化的草稿' : '优化提示词'

  return React.createElement(
    'span',
    { className: 'dspo-anchor' },
    React.createElement(
      'button',
      {
        ref: buttonRef,
        type: 'button',
        className: `dsh-prompt-optimizer-button${panelOpen ? ' is-open' : ''}`,
        title: hint,
        'aria-label': label,
        disabled,
        onClick: handleClick,
      },
      canUndo && !panelOpen ? React.createElement(UndoIcon) : React.createElement(OptimizeIcon),
    ),
    panelOpen && buttonRef.current !== null
      ? (Portal === null
        ? React.createElement(OptimizePanel, {
          draft,
          anchorEl: buttonRef.current,
          onApply: handleApply,
          onClose: () => setPanelOpen(false),
        })
        : React.createElement(Portal, null, React.createElement(OptimizePanel, {
          draft,
          anchorEl: buttonRef.current,
          onApply: handleApply,
          onClose: () => setPanelOpen(false),
        })))
      : null,
  )
}

function NullDockEntry() {
  return null
}

/** Styles of the composer button, the preview panel, and the settings section. */
const PAGE_STYLE = `
@keyframes dsh-prompt-optimizer-spin { to { transform: rotate(360deg) } }
@keyframes dspo-panel-enter { from { transform: translateY(6px) scale(0.98); } to { transform: none; } }

.dspo-anchor { position: relative; display: inline-flex; }
.dsh-prompt-optimizer-button { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: none; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; border-radius: 8px; transition: color 0.12s ease, background-color 0.12s ease; }
.dsh-prompt-optimizer-button:hover:enabled { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
.dsh-prompt-optimizer-button.is-open { color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); }
.dsh-prompt-optimizer-button:disabled { cursor: default; opacity: 0.45; }

.dspo-panel { position: fixed; z-index: 9999; display: flex; flex-direction: column; max-height: min(60vh, 520px); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; box-shadow: var(--dsw-shadow-lv3); overflow: hidden; font-family: var(--dsw-font-family); color: var(--dsw-alias-label-primary); animation: dspo-panel-enter 0.16s ease-out; }
.dspo-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px 10px 28px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.dspo-panel-title { font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dspo-panel-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.dspo-panel-template { width: auto; min-width: 96px; }
.dspo-panel-body { display: flex; flex-direction: column; gap: 10px; padding: 12px; overflow: auto; }
.dspo-panel-body.is-folded { height: 0; flex: 0 0 auto; padding-top: 0; padding-bottom: 0; overflow: hidden; }
.dspo-panel-loading { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.dspo-resize-grip { position: absolute; left: 0; top: 0; width: 16px; height: 16px; cursor: nwse-resize; border-left: 2px solid var(--dsw-alias-border-l2); border-top: 2px solid var(--dsw-alias-border-l2); border-radius: 10px 0 0 0; }
.dspo-resize-grip[hidden] { display: none; }

.dspo-candidate { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); }
.dspo-candidate-text { margin: 0; font-size: 13px; line-height: 1.6; color: var(--dsw-alias-label-primary); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 200px; overflow: auto; }
.dspo-candidate-actions { display: flex; align-items: center; gap: 8px; }

.dspo { display: flex; flex-direction: column; gap: 18px; max-width: 720px; font-family: var(--dsw-font-family); color: var(--dsw-alias-label-primary); }
.dspo-title { margin: 0; font-size: 18px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dspo-intro { margin: 0; font-size: 13px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
.dspo-loading { margin: 0; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.dspo-error { margin: 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-state-error-primary); }
.dspo-group { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; }
.dspo-group-head { display: flex; flex-direction: column; gap: 4px; }
.dspo-group-title { margin: 0; font-size: 14px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dspo-group-desc { margin: 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
.dspo-field { display: flex; flex-direction: column; gap: 6px; }
.dspo-label { font-size: 13px; color: var(--dsw-alias-label-primary); }
.dspo-select, .dspo-input, .dspo-textarea { width: 100%; padding: 7px 10px; font: inherit; font-size: 13px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; }
.dspo-textarea { min-height: 96px; resize: vertical; line-height: 1.6; }
.dspo-select:disabled, .dspo-input:disabled, .dspo-textarea:disabled { opacity: 0.55; }
.dspo-segmented { display: flex; flex-wrap: wrap; gap: 6px; }
.dspo-seg { padding: 6px 12px; font: inherit; font-size: 13px; color: var(--dsw-alias-label-secondary); background: transparent; border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; cursor: pointer; }
.dspo-seg.is-active { color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-brand-primary); }
.dspo-seg:disabled { cursor: default; opacity: 0.55; }
.dspo-help { margin: 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
.dspo-levels { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; }
.dspo-level { font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
.dspo-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dspo-btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 16px; font: inherit; font-size: 13px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; cursor: pointer; transition: color 0.12s ease, background-color 0.12s ease, border-color 0.12s ease; }
.dspo-btn:hover:enabled { border-color: var(--dsw-alias-border-l2); }
.dspo-btn.is-primary { color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.dspo-btn-quiet { padding: 5px 10px; font-size: 12px; }
.dspo-btn-icon { padding: 5px; }
.dspo-btn:disabled { cursor: default; opacity: 0.5; }
.dspo-toast { font-size: 12px; }
.dspo-toast.is-ok { color: var(--dsw-alias-state-success-primary); }
.dspo-toast.is-bad { color: var(--dsw-alias-state-error-primary); }
.dspo-template-row { display: flex; align-items: flex-start; gap: 8px; }
.dspo-template-row .dspo-input { flex: 1 1 120px; }
.dspo-template-row .dspo-textarea { flex: 2 1 240px; min-height: 64px; }
`

export function apply(ctx: any): void {
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = PAGE_STYLE
    document.head.appendChild(style)
    return () => { style.remove() }
  }, '@dsh-external/ui-prompt-optimizer: styles')

  // The super-injector preflight only accepts a curated slot whitelist, so a
  // no-op dock entry keeps the bundle valid while the real control lives in
  // the composer tool row.
  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register({
      name: 'conversation.input.dock',
      id: '@dsh-external/ui-prompt-optimizer-dock-placeholder',
      order: 100,
    }, NullDockEntry),
  )
  ctx.slots.inject('conversation.input.right', () =>
    ctx.slots.register({
      name: 'conversation.input.right',
      id: '@dsh-external/ui-prompt-optimizer-button',
      order: 100,
    }, PromptOptimizerButton),
  )

  // Settings → 提示词优化: the model, prompt, and generation settings.
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({
      name: 'settings.section',
      id: 'prompt-optimizer',
      order: 30,
      label: () => '提示词优化',
    }, PromptOptimizerSection),
  )
}
