// Prompt improver. Three ways in:
//  - the "Improve prompt" button above the prompt box (rewrites the draft in a terminal,
//    opens the Prompt studio in the Claude app, whose prompt box mods cannot read)
//  - the Prompt studio pane: type a rough prompt, get a better one, send or copy it
//  - Auto-improve: every prompt you send is rewritten before Claude reads it
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PromptSubmitInput } from 'claude-code'

import { routeSubmit } from './router'
import { clip } from './state'

const polish = atom({ plugin: 'agent-hub', key: 'polish' } as const, null)
const isPolishing = atom({ plugin: 'agent-hub', key: 'isPolishing' } as const, false)
const isAutoImprove = atom({ plugin: 'agent-hub', key: 'isAutoImprove' } as const, false)
const studio = atom({ plugin: 'agent-hub', key: 'studio' } as const, null)

const MODEL = 'sonnet'
const STUDIO = 'prompt-studio'
// Prompts shorter than this ("yes", "go ahead") are sent as typed.
const MIN_AUTO = 25
// Start a prompt with this to skip Auto-improve once.
const RAW = '!raw '

const SYSTEM = `You improve prompts that a person is about to send to Claude, an AI coding and work assistant.
Rewrite the draft so it is clear, specific and easy to act on:
- keep the person's intent, facts, names, file paths and code exactly
- say the goal first, then any constraints, context and what a good result looks like
- fill obvious gaps only when the conversation so far makes them clear; never invent requirements
- keep it about as short as it can be while being clear; a one-line ask can stay one or two lines
- write in the person's own voice and language, plain and direct, no em dashes, no filler
Do not answer the prompt. Output only the improved prompt text, with no preamble or quotes.`

async function rewrite($: EngineInterface, text: string): Promise<string | undefined> {
  const rows = await $.session.messages({ last: 4 })
  const context = 'deny' in rows ? '' : rows.map(row => `${row.role}: ${clip(row.text, 500)}`).join('\n')
  const reply = await $.model.complete({
    model: MODEL,
    system: SYSTEM,
    maxTokens: 2000,
    prompt: context
      ? `Conversation so far (for context only):\n${context}\n\nDraft to improve:\n${text}`
      : `Draft to improve:\n${text}`,
  })
  return reply.isAnswered && reply.text.trim() ? reply.text.trim() : undefined
}

async function improveInStudio($: EngineInterface, draft: string) {
  await update($, studio, () => ({ draft, improved: '' }))
  await update($, isPolishing, () => true)
  try {
    const improved = await rewrite($, draft)
    await update($, studio, () =>
      improved ? { draft, improved } : { draft, improved: '', error: 'The model gave no answer. Try again.' })
    return improved
  } finally {
    await update($, isPolishing, () => false)
  }
}

// The band's button: rewrite the draft in place where the box can be read, else open the studio.
async function improveDraft($: EngineInterface) {
  if (await read($, isPolishing)) return
  const { text } = await $.prompt.read()
  if (!text.trim()) {
    await $.ui.open({ id: STUDIO, title: 'Prompt studio', focus: true })
    return
  }
  await update($, isPolishing, () => true)
  try {
    const improved = await rewrite($, text)
    if (!improved) {
      $.ui.toast('Could not improve the prompt this time.')
      return
    }
    const filled = await $.prompt.fill({ text: improved, mode: 'replace' })
    if (filled.isFilled) {
      await update($, polish, () => ({ original: text, improved }))
    } else {
      await update($, studio, () => ({ draft: text, improved }))
      await $.ui.open({ id: STUDIO, title: 'Prompt studio', focus: true })
    }
  } finally {
    await update($, isPolishing, () => false)
  }
}

export async function polishStart($: EngineInterface) {
  await $.command.register({
    name: 'improve',
    description: 'Improve a prompt: /improve <rough prompt>, or no text to open the Prompt studio',
    argumentHint: '[rough prompt]',
  })
  await $.command.register({
    name: 'auto-improve',
    description: 'Rewrite every prompt you send before Claude reads it: on or off',
    argumentHint: 'on | off',
  })
  const saved = await $.store.get('isAutoImprove')
  if (typeof saved === 'boolean') await update($, isAutoImprove, () => saved)
}

// Called from the mod's one prompt.submit hook; answers the text to send on.
export async function polishSubmit($: EngineInterface, e: PromptSubmitInput): Promise<string> {
  if (e.text.startsWith(RAW)) return e.text.slice(RAW.length)
  const isTyped = e.origin?.kind === 'composer' || e.origin?.kind === 'bridge'
  if (!isTyped || e.command) return e.text
  if (await read($, polish)) await update($, polish, () => null)
  if (!(await read($, isAutoImprove)) || e.text.trim().length < MIN_AUTO) return e.text

  $.ui.status('Improving your prompt…')
  const improved = await rewrite($, e.text).catch(() => undefined)
  $.ui.status(undefined)
  if (!improved) return e.text
  await $.session.append({
    message: { type: 'system', content: [{ type: 'text', text: `Auto-improved prompt (start with "!raw " to skip):\n\n${improved}` }] },
  })
  return improved
}

export function polisher(on: On) {
  on('command.run', { command: 'improve' }, async ($, e) => {
    const draft = e.args.trim()
    if (!draft) {
      const { isPlaced } = await $.ui.open({ id: STUDIO, title: 'Prompt studio', focus: true })
      return { text: isPlaced ? 'Prompt studio opened.' : 'Usage: /improve <your rough prompt>' }
    }
    const improved = await improveInStudio($, draft)
    if (!improved) return { text: 'Could not improve that prompt. Try again.' }
    const filled = await $.prompt.fill({ text: improved, mode: 'replace' })
    if (!filled.isFilled) await $.ui.open({ id: STUDIO, title: 'Prompt studio' })
    return {
      text: filled.isFilled
        ? 'Improved prompt is in your prompt box. Review it, then send.'
        : `Improved prompt (send it from the Prompt studio, or copy it):\n\n${improved}`,
      isTextDisplayOnly: true,
    }
  })

  on('command.run', { command: 'auto-improve' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    const isOn = arg === 'on' ? true : arg === 'off' ? false : !(await read($, isAutoImprove))
    await update($, isAutoImprove, () => isOn)
    await $.store.set('isAutoImprove', isOn)
    return {
      text: isOn
        ? `Auto-improve is on. Prompts of ${MIN_AUTO}+ characters are rewritten before Claude reads them. Start one with "!raw " to send it as typed.`
        : 'Auto-improve is off.',
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || e.props.isWorking) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const busy = await read($, isPolishing)
    const done = await read($, polish)
    const auto = await read($, isAutoImprove)

    if (busy) {
      return (
        <Box>
          <Text color="claude">✦ Improving your prompt…</Text>
        </Box>
      )
    }

    if (done) {
      return (
        <Box gap={1}>
          <Text color="success">✦ Prompt improved.</Text>
          <Button
            key="undo"
            label="Undo"
            onPress={async () => {
              await $.prompt.fill({ text: done.original, mode: 'replace' })
              await update($, polish, () => null)
            }}
          />
          <Button key="keep" label="Keep" onPress={() => update($, polish, () => null)} />
        </Box>
      )
    }

    return (
      <Box gap={1}>
        <Button key="improve" label="✦ Improve prompt" variant="primary" onPress={() => improveDraft($)} />
        <Button
          key="auto"
          label={auto ? 'Auto-improve: on' : 'Auto-improve: off'}
          onPress={async () => {
            await update($, isAutoImprove, was => !was)
            await $.store.set('isAutoImprove', await read($, isAutoImprove))
          }}
        />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: STUDIO }, async ($, e) => {
    const { Box, Button, Input, Text } = $.ui.resolve(e)
    const state = await read($, studio)
    const busy = await read($, isPolishing)
    const auto = await read($, isAutoImprove)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold color="claude">✦ Prompt studio</Text>
          <Text dimColor>Write it rough. Get it clear. Send it.</Text>
        </Box>

        <Input
          key="draft"
          label="Your prompt"
          placeholder="e.g. fix the login thing, it breaks on mobile"
          rows={4}
          value={state?.draft ?? ''}
          submitLabel={busy ? 'Improving…' : 'Improve'}
          autoFocus
          onSubmit={async value => {
            if (value.trim() && !(await read($, isPolishing))) await improveInStudio($, value.trim())
          }}
        />

        {busy && <Text color="claude">Improving…</Text>}
        {state?.error && <Text color="error">{state.error}</Text>}

        {state && state.improved && !busy && (
          <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX={1} gap={1}>
            <Text bold color="success">Improved</Text>
            <Text>{state.improved}</Text>
            <Box gap={1} flexWrap="wrap">
              <Button
                key="send"
                label="Send it"
                variant="primary"
                onPress={async () => {
                  const text = state.improved
                  await update($, studio, () => null)
                  await routeSubmit($, { text, origin: { kind: 'composer' } }).catch(() => undefined)
                  await $.prompt.submit({ text })
                  await $.ui.close({ id: STUDIO })
                }}
              />
              <Button
                key="copy"
                label="Copy"
                onPress={async p => {
                  await $.ui.copy({ text: state.improved, surface: p.surface })
                  $.ui.toast('Copied. Paste it into the prompt box.')
                }}
              />
              <Button
                key="again"
                label="Try again"
                onPress={() => improveInStudio($, state.draft)}
              />
              <Button
                key="mine"
                label="Send mine instead"
                onPress={async () => {
                  const text = state.draft
                  await update($, studio, () => null)
                  await routeSubmit($, { text, origin: { kind: 'composer' } }).catch(() => undefined)
                  await $.prompt.submit({ text })
                  await $.ui.close({ id: STUDIO })
                }}
              />
            </Box>
          </Box>
        )}

        <Box gap={1}>
          <Button
            key="auto"
            label={auto ? 'Auto-improve: on' : 'Auto-improve: off'}
            onPress={async () => {
              await update($, isAutoImprove, was => !was)
              await $.store.set('isAutoImprove', await read($, isAutoImprove))
            }}
          />
          <Text dimColor>{auto ? 'Every prompt you send gets improved first.' : 'Turn on to improve every prompt as you send it.'}</Text>
        </Box>
      </Box>
    )
  })
}
