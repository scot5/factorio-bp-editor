import type { JsonObject, JsonValue } from '@core/codec'
import {
  messagesOf,
  newMessage,
  signalId,
  signalValue,
  withItem,
  withMessage,
  type MessagePatch
} from '@core/edit'
import { EditableText } from '../components/EditableText'
import { ConditionEditor } from './ConditionEditor'
import { AddButton, Check, RemoveButton, SignalField, type FormContext } from './FormParts'
import { GROUP } from './form-styles'

/**
 * Display panels (docs/spec/05-editing.md § Inspector editing): the panel's
 * own icon, text and switches (top-level keys) in the settings, and the
 * messages a circuit condition shows in the circuit network section.
 */

export function DisplayPanelRows({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element {
  const raw = ctx.entity as Record<string, JsonValue | undefined>
  const flag = (key: string, label: string): React.JSX.Element => (
    <dd className="col-span-2">
      <Check
        checked={raw[key] === true}
        label={label}
        onChange={(on) => ctx.set(key, on || undefined, `Set ${label.toLowerCase()}`)}
        testId={`form-${key.replaceAll('_', '-')}`}
      />
    </dd>
  )
  return (
    <>
      <dt>Icon</dt>
      <dd className="flex">
        <SignalField
          db={ctx.db}
          value={signalValue(raw['icon'])}
          onPick={(s) => ctx.set('icon', s ? signalId(s) : undefined, 'Set panel icon')}
          placeholder="None"
          testId="form-panel-icon"
        />
      </dd>
      <dt>Text</dt>
      <dd>
        <EditableText
          value={typeof raw['text'] === 'string' ? raw['text'] : ''}
          placeholder="None"
          onCommit={(text) => ctx.set('text', text || undefined, 'Set panel text')}
          testId="form-panel-text"
        />
      </dd>
      {flag('always_show', 'Always show in alt mode')}
      {flag('show_in_chart', 'Show in chart')}
    </>
  )
}

export function DisplayPanelMessages({
  ctx,
  cb
}: Readonly<{
  ctx: FormContext
  cb: Readonly<Record<string, JsonValue | undefined>>
}>): React.JSX.Element {
  const messages = messagesOf(cb as JsonObject)
  const save = (next: JsonObject[], label: string): void =>
    ctx.setCb({ parameters: next.length ? next : undefined }, label)
  const update = (i: number, patch: MessagePatch, label: string): void =>
    save(withItem(messages, i, withMessage(messages[i]!, patch)), label)
  return (
    <>
      <dt className="col-span-2">Messages</dt>
      <dd className="col-span-2 space-y-1" data-testid="form-panel-messages">
        {messages.map((m, i) => (
          <div
            key={i} // NOSONAR: messages have no id in the blueprint; the position is their identity
            className={GROUP}
            data-testid={`form-panel-msg-${i}`}
          >
            <div className="flex min-w-0 items-center gap-1">
              <SignalField
                db={ctx.db}
                value={signalValue(m['icon'])}
                onPick={(s) => update(i, { icon: s ?? null }, 'Set message icon')}
                placeholder="No icon"
                testId={`form-panel-msg-${i}-icon`}
              />
              <span className="ml-auto" />
              <RemoveButton
                label="Remove message"
                onClick={() => save(withItem(messages, i, null), 'Remove message')}
                testId={`form-panel-msg-${i}-remove`}
              />
            </div>
            <EditableText
              value={typeof m['text'] === 'string' ? m['text'] : ''}
              placeholder="No text"
              onCommit={(text) => update(i, { text }, 'Set message text')}
              testId={`form-panel-msg-${i}-text`}
            />
            <ConditionEditor
              db={ctx.db}
              value={m['condition']}
              onChange={(condition) => update(i, { condition }, 'Set message condition')}
              testId={`form-panel-msg-${i}-cond`}
            />
          </div>
        ))}
        <AddButton
          label="Message"
          onClick={() => save([...messages, newMessage()], 'Add message')}
          testId="form-panel-add-message"
        />
      </dd>
    </>
  )
}
