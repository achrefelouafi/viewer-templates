import { Square } from 'lucide-react'
import { memo, type ReactNode, useEffect, useRef } from 'react'
import { useAnimationStore } from './store'

/**
 * Code build's conversation: while the template plays, the screen splits, this chat on one side
 * and the 3D view on the other (`ProjectViewer`), and the rest of the interface steps aside. The
 * person asks for the house; the reply writes the build script out line by line, in time with the
 * pieces appearing beside it. It takes the interface theme (light or dark) from the glass palette
 * in styles.css. Esc, or Stop in its header, ends the run.
 */

/** Whether Code build's split screen is on: the template is playing or paused. */
export function useCodeSplit(): boolean {
  return useAnimationStore((s) => s.template === 'code' && (s.status === 'playing' || s.status === 'paused') && s.codePlan !== null)
}

const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t)

/** One line of the script with its syntax colours. */
const CodeLine = memo(function CodeLine({ text, number }: { text: string; number: number }) {
  return (
    <div className="code-chat-line">
      <span className="code-chat-gutter">{number}</span>
      <span>{paint(text)}</span>
    </div>
  )
})

function paint(text: string) {
  if (text.startsWith('//')) return <span className="code-chat-comment">{text}</span>
  const pattern = /("[^"]*"?)|(\b\d+(?:\.\d+)?\b)|(\b(?:const|await|new)\b)|([A-Za-z_]\w*(?=\())|(\s+|.)/g
  const parts: ReactNode[] = []
  let key = 0
  for (const match of text.matchAll(pattern)) {
    const [token, string, number, keyword, fn] = match
    const kind = string ? 'string' : number ? 'number' : keyword ? 'keyword' : fn ? 'fn' : null
    parts.push(kind ? <span className={`code-chat-${kind}`} key={key++}>{token}</span> : <span key={key++}>{token}</span>)
  }
  return parts
}

/** Text that types out between `start` and `end`. */
function typed(text: string, time: number, start: number, end: number) {
  return text.slice(0, Math.floor(text.length * clamp01((time - start) / Math.max(0.01, end - start))))
}

export function CodeChat({ projectName }: { projectName: string }) {
  const plan = useAnimationStore((s) => s.codePlan)
  const time = useAnimationStore((s) => s.time)
  const status = useAnimationStore((s) => s.status)
  const scroller = useRef<HTMLDivElement>(null)

  // Esc ends the run, the way Stop does.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') useAnimationStore.getState().stop()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const lines = plan?.lines ?? []
  let current = -1
  for (let i = 0; i < lines.length; i++) if (lines[i]!.start <= time) current = i
  const done = plan ? time >= plan.end - 0.9 : false

  // Keep the newest line in view as the script grows.
  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [current, done])

  if (!plan) return null
  const name = projectName.trim() || 'this house'
  const ask = `Build ${name} for me: every wall, door, window and piece of furniture, floor by floor.`
  const intro = `On it. I'll write the build script for ${name} and run each line as I go.`
  const introStart = plan.start + 0.5
  const introEnd = Math.max(introStart + 0.2, (lines[0]?.start ?? introStart + 1) - 0.15)
  const line = lines[current]
  const pieces = lines.filter((l) => !l.text.startsWith('//')).length - 2
  const outro = `Done. ${name} is built: ${Math.max(0, pieces)} pieces from ${lines.length} lines.`

  return (
    <aside aria-label="Code build conversation" className="code-chat">
      <header className="code-chat-header">
        <div className="min-w-0">
          <p className="code-chat-title">Code build</p>
          <p className="code-chat-sub">{name}</p>
        </div>
        <span className="code-chat-progress">{Math.max(0, current + 1)} / {lines.length}</span>
        <button
          aria-label="Stop the build"
          className="code-chat-stop"
          onClick={() => useAnimationStore.getState().stop()}
          title="Stop (Esc)"
          type="button"
        >
          <Square className="size-3" />
          Stop
        </button>
      </header>

      <div className="code-chat-scroll" ref={scroller}>
        {time >= plan.start && (
          <div className="code-chat-row code-chat-row-user">
            <p className="code-chat-bubble">{ask}</p>
          </div>
        )}
        {time >= introStart && (
          <div className="code-chat-row">
            <span aria-hidden className="code-chat-avatar">✳</span>
            <div className="min-w-0 flex-1">
              <p className="code-chat-text">{typed(intro, time, introStart, introEnd)}</p>
              {current >= 0 && (
                <div className="code-chat-code">
                  <div className="code-chat-file">build.ts</div>
                  <pre>
                    {lines.slice(0, current).map((l, i) => <CodeLine key={i} number={i + 1} text={l.text} />)}
                    {line && (
                      <div className="code-chat-line">
                        <span className="code-chat-gutter">{current + 1}</span>
                        <span>
                          {paint(typed(line.text, time, line.start, line.end))}
                          {!done && status === 'playing' && <span aria-hidden className="code-chat-caret" />}
                        </span>
                      </div>
                    )}
                  </pre>
                </div>
              )}
              {done && <p className="code-chat-text">{outro}</p>}
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}
