import { useMemo } from 'react'
import type { JsonObject, JsonValue } from '@core/codec'
import {
  defaultImportFrom,
  defaultRequestCount,
  newSection,
  nonEmpty,
  planetChoices,
  requestForm,
  sectionsOf,
  withItem,
  withRequestFlag,
  withSections
} from '@core/edit'
import { AddButton, Check, type FormContext } from './FormParts'
import { SectionEditor, type RequestOptions } from './SectionEditor'

/**
 * Logistic requests (docs/spec/05-editing.md § Inspector editing): the
 * `request_filters` sections of requester and buffer chests, roboports, space
 * platform hubs, cargo landing pads and spidertrons.
 */
export function RequestSection({ ctx }: Readonly<{ ctx: FormContext }>): React.JSX.Element | null {
  const { db, entity } = ctx
  const spec = requestForm(ctx.type, db?.entities[entity.name]?.stats)
  const options = useMemo<RequestOptions>(
    () => ({
      ...(spec?.importFrom && db ? { planets: planetChoices(db) } : {}),
      defaults: (item) => ({
        count: defaultRequestCount(db, item),
        importFrom: defaultImportFrom(db)
      })
    }),
    [db, spec?.importFrom]
  )
  const raw = entity['request_filters'] as JsonValue | undefined
  // 1.1 request lists are migrated on import; anything else is left to Raw JSON.
  if (!spec || Array.isArray(raw)) return null
  const sections = sectionsOf(raw)
  const save = (next: JsonObject[], label: string): void =>
    ctx.set('request_filters', nonEmpty(withSections(raw, next)), label)
  const flag = (
    key: 'request_from_buffers' | 'trash_not_requested',
    label: string
  ): React.JSX.Element => (
    <dd className="col-span-2">
      <Check
        checked={typeof raw === 'object' && raw !== null && raw[key] === true}
        label={label}
        onChange={(on) =>
          ctx.set('request_filters', withRequestFlag(raw, key, on), `Set ${label.toLowerCase()}`)
        }
        testId={`form-req-${key.replaceAll('_', '-')}`}
      />
    </dd>
  )
  return (
    <>
      <div className="panel-title mt-2">Logistic requests</div>
      <dl className="kv" data-testid="request-forms">
        {spec.requestFromBuffers && flag('request_from_buffers', 'Request from buffer chests')}
        {spec.trashNotRequested && flag('trash_not_requested', 'Trash unrequested')}
        <dd className="col-span-2 space-y-1" data-testid="form-req-sections">
          {sections.map((section, si) => (
            <SectionEditor
              key={typeof section['index'] === 'number' ? section['index'] : `at-${si}`}
              db={db}
              section={section}
              requests={options}
              onChange={(next, label) => save(withItem(sections, si, next), label)}
              testId={`form-req-section-${si}`}
            />
          ))}
          <AddButton
            label="Section"
            onClick={() => save([...sections, newSection(sections)], 'Add section')}
            testId="form-req-add-section"
          />
        </dd>
      </dl>
    </>
  )
}
