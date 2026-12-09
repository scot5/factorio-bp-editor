import { beforeEach, describe, expect, it } from 'vitest'
import { useBookImport } from './book-import'

describe('useBookImport', () => {
  beforeEach(() => useBookImport.setState({ queue: [] }))

  it('shows queued books one at a time, each with its own id', () => {
    const { ask, close } = useBookImport.getState()
    ask('first')
    ask('second')
    const [a, b] = useBookImport.getState().queue
    expect([a?.text, b?.text]).toEqual(['first', 'second'])
    expect(a?.id).not.toBe(b?.id)
    close()
    expect(useBookImport.getState().queue.map((q) => q.text)).toEqual(['second'])
    close()
    expect(useBookImport.getState().queue).toEqual([])
  })
})
