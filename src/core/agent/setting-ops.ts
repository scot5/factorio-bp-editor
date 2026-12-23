import type { JsonValue } from '../codec'
import {
  setEntityProperty,
  setModules,
  setQuality,
  setRecipe,
  type Command,
  type EntitiesArgs
} from '../edit'
import type { PrototypeDb } from '../prototypes'
import type { AgentOp } from './ops'

/**
 * Agent ops that change settings of entities and nothing else
 * (docs/spec/07-agent-acp.md § Write tools). On a variant they become the
 * variant's own settings (`variant-ops.ts`).
 */

/** One op as a command call. */
export type Step = [Command<never>, unknown]

export const step = <A>(command: Command<A>, args: A): Step => [command as Command<never>, args]

const SETTING_OPS = ['set_recipe', 'set_quality', 'set_modules', 'set_property'] as const

export type SettingOp = Extract<AgentOp, { op: (typeof SETTING_OPS)[number] }>

export const isSettingOp = (op: AgentOp): op is SettingOp =>
  (SETTING_OPS as readonly string[]).includes(op.op)

/** The command of a setting op on the entities `targets` names. */
export function settingStep(op: SettingOp, targets: EntitiesArgs, db: PrototypeDb | null): Step {
  switch (op.op) {
    case 'set_recipe':
      return step(setRecipe, {
        ...targets,
        recipe: op.recipe ?? undefined,
        ...(op.quality ? { quality: op.quality } : {}),
        db
      })
    case 'set_quality':
      return step(setQuality, { ...targets, quality: op.quality, db })
    case 'set_modules':
      return step(setModules, {
        ...targets,
        modules: op.modules.map((m) =>
          m ? { name: m.name, ...(m.quality ? { quality: m.quality } : {}) } : null
        ),
        db
      })
    case 'set_property':
      return step(setEntityProperty, {
        ...targets,
        key: op.key,
        value: (op.value ?? undefined) as JsonValue | undefined
      })
  }
}
