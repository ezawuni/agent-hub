// Model router: sends each prompt's turn to the cheapest model that can handle it.
// Simple questions go to Haiku, everyday tasks to Sonnet, heavy work stays on
// the session's own model. The whole conversation and all tools stay available.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PromptSubmitInput } from 'claude-code'

import type { RouteDecision, RouteTier } from '../types'
import { clip } from './state'

const forceNext = atom({ plugin: 'agent-hub', key: 'forceNext' } as const, null)
const isRouterOn = atom({ plugin: 'agent-hub', key: 'isRouterOn' } as const, true)
const routes = atom({ plugin: 'agent-hub', key: 'routes' } as const, [], { shape: 'routes-1' })
const tokens = atom({ plugin: 'agent-hub', key: 'tokens' } as const, [], { shape: 'tokens-1' })

// Past this much context, a model switch loses the prompt cache and can cost
// more than it saves, so long conversations stay on the main model.
const MAX_CONTEXT_TO_ROUTE = 60_000

const LABELS = {
  'quick-question-or-chat': 'haiku',
  'everyday-task': 'sonnet',
  'complex-multi-step-work': 'main',
} as const satisfies Record<string, RouteTier>

const ALIAS: Record<Exclude<RouteTier, 'main'>, string> = { haiku: 'haiku', sonnet: 'sonnet' }

const looksHeavy = (text: string) =>
  text.length > 1500 || text.includes('```') || /\n.*\n.*\n.*\n.*\n/.test(text)

async function lastReply($: EngineInterface) {
  const rows = await $.session.messages({ last: 2 })
  if ('deny' in rows) return ''
  const reply = [...rows].reverse().find(row => row.role === 'assistant')
  return reply ? clip(reply.text, 600) : ''
}

async function decide($: EngineInterface, text: string): Promise<Omit<RouteDecision, 'at' | 'prompt' | 'model'>> {
  const forced = await read($, forceNext)
  if (forced) {
    await update($, forceNext, () => null)
    return { tier: forced, why: 'forced with /route' }
  }
  if (looksHeavy(text)) return { tier: 'main', why: 'long or code-heavy prompt' }

  const { context } = await $.session.usage()
  if ((context.tokens ?? 0) > MAX_CONTEXT_TO_ROUTE) {
    return { tier: 'main', why: 'long conversation: cached main model is cheaper' }
  }

  const before = await lastReply($)
  const asked = before
    ? `Assistant's previous message (for context): ${before}\n\nUser's new message: ${text}`
    : `User's message: ${text}`
  try {
    const label = await $.model.classify(asked, Object.keys(LABELS), { model: 'haiku' })
    if (label === undefined) return { tier: 'main', why: 'unsure, kept on main' }
    return { tier: LABELS[label as keyof typeof LABELS], why: label.replace(/-/g, ' ') }
  } catch {
    return { tier: 'main', why: 'classifier failed, kept on main' }
  }
}

let pending: RouteTier | undefined
const turnTier = new Map<string, RouteTier>()

// Called from the mod's one prompt.submit hook: picks the model for the turn.
export async function routeSubmit($: EngineInterface, e: Pick<PromptSubmitInput, 'text' | 'origin' | 'command'>) {
    pending = undefined
    const origin = e.origin
    const isTyped = origin?.kind === 'composer' || origin?.kind === 'bridge' ||
      (origin?.kind === 'plugin' && origin.name === 'agent-hub')
    if (!isTyped || e.command || !(await read($, isRouterOn))) return

    const main = await $.session.model()
    const choice = await decide($, e.text)
    pending = choice.tier
    const model = choice.tier === 'main' ? main : ALIAS[choice.tier]
    const decision: RouteDecision = {
      ...choice,
      model,
      at: await $.clock.now(),
      prompt: clip(e.text, 80),
    }
    await update($, routes, list => [...list, decision].slice(-50))
    $.ui.status(`router: ${model} (${choice.why})`)
}

export async function routerStart($: EngineInterface) {
  await $.command.register({
    name: 'route',
    description: 'Model router: on, off, status, or force the next prompt to haiku, sonnet or main',
    argumentHint: 'on | off | status | haiku | sonnet | main',
  })
  const saved = await $.store.get('isRouterOn')
  if (typeof saved === 'boolean') await update($, isRouterOn, () => saved)
}

export function router(on: On) {

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined && pending !== undefined) {
      turnTier.set(e.turnId, pending)
      pending = undefined
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const tier = e.agentId === undefined ? turnTier.get(e.turnId) : undefined
    const model = tier && tier !== 'main' ? ALIAS[tier] : undefined
    const result = yield* next(model ? { ...e, model } : e)

    const usage = result.usage
    if (usage) {
      await update($, tokens, list => {
        const row = list.find(one => one.model === usage.model) ?? {
          model: usage.model, input: 0, output: 0, cached: 0, steps: 0,
        }
        const added = {
          ...row,
          input: row.input + usage.input_tokens + usage.cache_creation_input_tokens,
          output: row.output + usage.output_tokens,
          cached: row.cached + usage.cache_read_input_tokens,
          steps: row.steps + 1,
        }
        return [...list.filter(one => one.model !== usage.model), added]
      })
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      turnTier.delete(e.turnId)
      $.ui.status(undefined)
    }
    return next(e)
  })


  on('command.run', { command: 'route' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'on' || arg === 'off') {
      await update($, isRouterOn, () => arg === 'on')
      await $.store.set('isRouterOn', arg === 'on')
      return { text: `Model router is ${arg}.` }
    }
    if (arg === 'haiku' || arg === 'sonnet' || arg === 'main') {
      await update($, forceNext, () => arg)
      return { text: `Your next prompt goes to ${arg === 'main' ? 'the main model' : arg}.` }
    }
    const isOn = await read($, isRouterOn)
    const list = await read($, routes)
    const count = (tier: RouteTier) => list.filter(one => one.tier === tier).length
    const last = list.at(-1)
    return {
      text: [
        `Model router is ${isOn ? 'on' : 'off'}. Main model: ${await $.session.model()}.`,
        `This session: ${count('haiku')} prompts on haiku, ${count('sonnet')} on sonnet, ${count('main')} on main.`,
        last ? `Last: ${last.model} (${last.why}).` : '',
        'Use /route on, /route off, or /route haiku|sonnet|main to force your next prompt.',
      ].filter(Boolean).join('\n'),
    }
  })

}
