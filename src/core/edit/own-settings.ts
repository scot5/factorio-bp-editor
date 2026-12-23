import type { BlueprintEnvelope } from '../codec'
import { captureSettings } from '../variants/capture'
import type { VariantDef } from '../variants/types'
import type { Command } from './command'
import { emptyHistory, execute } from './history'
import { isSettingCommand, VARIANT_READ_ONLY, type SetVariantEntitiesArgs } from './variant'

export type OwnSettingsResult =
  { ok: true; args: SetVariantEntitiesArgs; warnings: string[] } | { ok: false; message: string }

/**
 * An entity edit on a variant, as own settings of the variant (docs/spec/10-variants.md
 * § Entity settings): the command runs on a copy of `resolved`, the blueprint
 * the variant resolves to, and what it changed becomes the arguments of
 * `setVariantEntities`. The resolved blueprint itself stays derived.
 */
export function ownSettings<A>(
  base: BlueprintEnvelope,
  variant: VariantDef | undefined,
  resolved: BlueprintEnvelope,
  command: Command<A>,
  args: A
): OwnSettingsResult {
  if (!variant || !isSettingCommand(command)) return { ok: false, message: VARIANT_READ_ONLY }
  const result = execute(resolved, emptyHistory(), command, args)
  if (!result.ok) return result
  const captured = captureSettings(base, variant, resolved, result.envelope)
  if (!captured.ok) return { ok: false, message: captured.message ?? VARIANT_READ_ONLY }
  const mergeKey = command.mergeKey?.(args)
  return {
    ok: true,
    args: {
      entities: captured.entities,
      label: command.label(args),
      ...(mergeKey === undefined ? {} : { mergeKey })
    },
    warnings: result.warnings
  }
}
