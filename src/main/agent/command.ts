import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Settings } from '../settings'
import type { AgentCommand } from './service'

/** The adapter package that runs Claude Code as an ACP agent (docs/spec/07-agent-acp.md). */
export const CLAUDE_ADAPTER_PACKAGE = '@agentclientprotocol/claude-agent-acp'

/** Absolute path of the bundled Claude adapter's entry script. */
export function claudeAdapterEntry(): string {
  const require = createRequire(__filename)
  const manifest = require.resolve(`${CLAUDE_ADAPTER_PACKAGE}/package.json`)
  const { bin } = require(manifest) as { bin: string | Record<string, string> }
  const entry = typeof bin === 'string' ? bin : Object.values(bin)[0]
  if (!entry) throw new Error(`${CLAUDE_ADAPTER_PACKAGE} has no bin entry`)
  return join(dirname(manifest), entry)
}

/**
 * The Claude Code binary unpacked next to `app.asar` in a packaged app, or
 * undefined when not packaged (or not found). The adapter would resolve the
 * SDK's platform package to a path inside `app.asar`, and no process can run a
 * file from inside the archive, so the prompt fails with "Internal error".
 * electron-builder unpacks the package (`asarUnpack`) to the flat
 * `app.asar.unpacked/node_modules`.
 */
export function unpackedClaudeCli(
  appDir = __dirname,
  resourcesPath: string | undefined = process.resourcesPath,
  exists: (path: string) => boolean = existsSync
): string | undefined {
  if (!resourcesPath || !/[\\/]app\.asar([\\/]|$)/.test(appDir)) return undefined
  const binary = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const target = `${process.platform}-${process.arch}`
  const packages = process.platform === 'linux' ? [target, `${target}-musl`] : [target]
  return packages
    .map((p) =>
      join(
        resourcesPath,
        'app.asar.unpacked',
        'node_modules',
        '@anthropic-ai',
        `claude-agent-sdk-${p}`,
        binary
      )
    )
    .find(exists)
}

/**
 * The command to start the agent: the user's custom command from settings, or
 * the bundled adapter run with Electron's own Node (`ELECTRON_RUN_AS_NODE`), so
 * users need no Node install. In a packaged app the adapter gets the unpacked
 * Claude Code binary in `CLAUDE_CODE_EXECUTABLE`.
 */
export function agentCommand(
  settings: Settings,
  execPath = process.execPath,
  entry = claudeAdapterEntry,
  cli = unpackedClaudeCli
): AgentCommand {
  const custom = sanitizeAgentSettings(settings.agent)
  if (custom.command) return { command: custom.command, args: custom.args ?? [] }
  const executable = cli()
  return {
    command: execPath,
    args: [entry()],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      ...(executable ? { CLAUDE_CODE_EXECUTABLE: executable } : {})
    }
  }
}

/** Keeps a well-formed custom command from untrusted settings JSON. */
export function sanitizeAgentSettings(value: unknown): { command?: string; args?: string[] } {
  if (!value || typeof value !== 'object') return {}
  const { command, args } = value as { command?: unknown; args?: unknown }
  if (typeof command !== 'string' || command.length === 0) return {}
  const cleanArgs = Array.isArray(args)
    ? args.filter((a): a is string => typeof a === 'string')
    : []
  return { command, args: cleanArgs }
}
