// Session link: lets this session talk to your other Claude Code sessions.
// /sessions lists them, /tell sends one a message, and messages that arrive
// show as a toast and in the dashboard's inbox.
import { atom, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { clip } from './state'

const inbox = atom({ plugin: 'agent-hub', key: 'inbox' } as const, [], { shape: 'inbox-1' })

const REMOTE = 'claude-code-remote'

type Peer = { id: string; title: string; status: string }

async function listPeers($: EngineInterface): Promise<Peer[] | string> {
  try {
    const own = await $.session.id()
    const res = await $.mcp.call(REMOTE, 'list_sessions', { mine: true, limit: 20 })
    const text = res.content.map(block => ('text' in block ? block.text : '')).join('')
    const data = JSON.parse(text) as { sessions?: { id: string; title?: string; status?: string; status_bucket?: string }[]; data?: unknown[] }
    const rows = (data.sessions ?? (data.data as typeof data.sessions) ?? [])
    return rows
      .filter(row => !own.includes(row.id) && !row.id.includes(own))
      .map(row => ({ id: row.id, title: row.title ?? '(untitled)', status: row.status_bucket ?? row.status ?? '' }))
  } catch (err) {
    return `Could not list sessions here (${String(err).slice(0, 160)}). You can still /tell a session by its id or name.`
  }
}

async function record($: EngineInterface, direction: 'in' | 'out', peer: string, text: string) {
  const at = await $.clock.now()
  await update($, inbox, list => [...list, { at, direction, peer: clip(peer, 40), text: clip(text, 300) }].slice(-40))
}

export async function linkStart($: EngineInterface) {
  await $.command.register({ name: 'sessions', description: 'List your other Claude Code sessions' })
  await $.command.register({
    name: 'tell',
    description: 'Send a message to another session: /tell <session id or name> <message>',
    argumentHint: '<session> <message>',
  })
}

export function link(on: On) {

  on('command.run', { command: 'sessions' }, async $ => {
    const peers = await listPeers($)
    if (typeof peers === 'string') return { text: peers }
    if (peers.length === 0) return { text: 'No other sessions found.' }
    return {
      text: ['Your other sessions:', ...peers.map(p => `- ${p.title}  [${p.status}]  ${p.id}`),
        '', 'Send one a message with /tell <id> <message>.'].join('\n'),
    }
  })

  on('command.run', { command: 'tell' }, async ($, e) => {
    const match = e.args.trim().match(/^(\S+)\s+([\s\S]+)$/)
    if (!match) return { text: 'Usage: /tell <session id or name> <message>' }
    const [, target = '', text = ''] = match
    const to = target.startsWith('session_') ? { sessionId: target } : target
    const sent = await $.session.send({ to, text })
    if (sent.isDelivered) {
      await record($, 'out', target, text)
      return { text: `Sent to ${target}.` }
    }
    return { text: `Not delivered: ${sent.reason}` }
  })

  // Messages the model sends with its own tools show up in the inbox too.
  on('session.send', async ($, e, next) => {
    const sent = await next(e)
    if (sent.isDelivered && e.origin.kind === 'model') await record($, 'out', e.to, e.text)
    return sent
  })

  on('session.receive', async ($, e, next) => {
    const kind = e.origin.kind
    if (kind === 'peer' || kind === 'peer-send-message' || kind === 'coordinator') {
      const from = 'teammate' in e.origin ? e.origin.teammate : kind === 'coordinator' ? 'coordinator' : 'another session'
      await record($, 'in', from, e.text)
      $.ui.toast(`Message from ${from}: ${clip(e.text, 80)}`)
    }
    return next(e)
  })
}
