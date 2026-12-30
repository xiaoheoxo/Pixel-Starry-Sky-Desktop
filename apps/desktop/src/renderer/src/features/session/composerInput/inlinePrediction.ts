import { StateEffect, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view'
import { tr } from '@/i18n/core'
import { isComposingKey } from '../live/approvals/cardKeys'
import { canComplete, firstCharacter } from '../prediction'
import type { Completion } from '../usePrediction'
import { pasteField } from './pasteFold'

const show = StateEffect.define<string>()

class Ghost extends WidgetType {
  constructor(readonly text: string) {
    super()
  }
  toDOM() {
    const span = document.createElement('span')
    span.style.color = 'var(--text-muted)'
    span.style.userSelect = 'none'
    span.title = tr('prediction.accept')
    span.textContent = this.text
    span.setAttribute('aria-hidden', 'true')
    return span
  }
}

/** 只在键入时安排请求。恢复草稿、撤销、粘贴、从外面写入都不会主动上传。 */
export function inlinePrediction(config: Completion): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations = Decoration.none
      suffix = ''
      timer?: ReturnType<typeof setTimeout>
      request?: AbortController
      composing = false
      constructor(readonly view: EditorView) {}

      clear() {
        clearTimeout(this.timer)
        this.timer = undefined
        this.request?.abort()
        this.request = undefined
        this.suffix = ''
        this.decorations = Decoration.none
      }

      dismiss() {
        if (this.suffix) this.view.dispatch({ effects: show.of('') })
        else this.clear()
      }

      eligible() {
        const { state, hasFocus, composing } = this.view
        const cursor = state.selection.main
        return (
          hasFocus &&
          !this.composing &&
          !composing &&
          cursor.empty &&
          cursor.head === state.doc.length &&
          state.selection.ranges.length === 1 &&
          !state.field(pasteField, false)?.length &&
          state.doc.length >= config.minimum &&
          state.doc.length <= 2000
        )
      }

      schedule() {
        clearTimeout(this.timer)
        this.timer = setTimeout(async () => {
          this.timer = undefined
          if (!this.eligible()) return
          const draft = this.view.state.doc.toString()
          if (!canComplete(draft, config.minimum)) return
          const request = (this.request = new AbortController())
          const text = await config.ask(draft, request.signal)
          if (this.request !== request) return
          this.request = undefined
          if (text && this.eligible()) this.view.dispatch({ effects: show.of(text) })
        }, config.delay)
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || (update.focusChanged && !update.view.hasFocus)) this.clear()
        for (const tx of update.transactions) {
          if (tx.docChanged && tx.isUserEvent('input.type') && !this.composing) this.schedule()
          for (const effect of tx.effects)
            if (effect.is(show)) {
              this.clear()
              this.suffix = effect.value
              if (this.suffix)
                this.decorations = Decoration.set([
                  Decoration.widget({ widget: new Ghost(this.suffix), side: 1 }).range(update.state.doc.length),
                ])
            }
        }
      }

      destroy() {
        this.clear()
      }
    },
    {
      decorations: plugin => plugin.decorations,
      eventHandlers: {
        compositionstart() {
          this.composing = true
          this.dismiss()
        },
        compositionend() {
          this.composing = false
          this.schedule()
        },
        blur() {
          this.dismiss()
        },
        keydown(event, view) {
          if (
            isComposingKey(event) ||
            this.composing ||
            event.shiftKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey
          )
            return false
          if (event.key === 'Escape' && (this.suffix || this.timer || this.request)) {
            event.stopPropagation()
            this.dismiss()
            return true
          }
          if (!this.suffix || !this.eligible() || (event.key !== 'Tab' && event.key !== 'ArrowRight')) return false
          const insert = event.key === 'Tab' ? this.suffix : firstCharacter(this.suffix)
          const from = view.state.doc.length
          view.dispatch({
            changes: { from, insert },
            selection: { anchor: from + insert.length },
            effects: show.of(this.suffix.slice(insert.length)),
            scrollIntoView: true,
            userEvent: 'input.complete',
          })
          return true
        },
      },
    },
  )
}
