// Agent hub: a live control room beside the chat.
// Tabs: Overview, Agents, Activity, Router. Charts draw as SVG in the apps and as
// bars in a terminal.
import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, On } from 'claude-code'

import type { HubTab, ModelTokens, RouteDecision, ToolEvent } from '../types'
import { PANE, clip } from './state'

const inbox = atom({ plugin: 'agent-hub', key: 'inbox' } as const, [], { shape: 'inbox-1' })
const isRouterOn = atom({ plugin: 'agent-hub', key: 'isRouterOn' } as const, true)
const routes = atom({ plugin: 'agent-hub', key: 'routes' } as const, [], { shape: 'routes-1' })
const tick = atom({ plugin: 'agent-hub', key: 'tick' } as const, 0)
const tokens = atom({ plugin: 'agent-hub', key: 'tokens' } as const, [], { shape: 'tokens-1' })
const tools = atom({ plugin: 'agent-hub', key: 'tools' } as const, [], { shape: 'tools-1' })
const tab = atom({ plugin: 'agent-hub', key: 'tab' } as const, 'overview')

const TITLE = 'Agent hub'

// Palette that reads on light and dark backgrounds.
const HEX = {
  claude: '#D97757',
  blue: '#6A9BCC',
  green: '#5FA36B',
  amber: '#D4A23A',
  red: '#D25B5B',
  track: '#8C8C8C33',
  label: '#8C8C8C',
}
const TIER_HEX = { haiku: HEX.green, sonnet: HEX.blue, main: HEX.claude }
const TIER_NAME = { haiku: 'Haiku', sonnet: 'Sonnet', main: 'Main' }

const STATUS: Record<string, { glyph: string; color: string; word: string }> = {
  running: { glyph: '●', color: 'claude', word: 'running' },
  pending: { glyph: '○', color: 'warning', word: 'starting' },
  waiting: { glyph: '◐', color: 'warning', word: 'waiting' },
  idle: { glyph: '◌', color: 'subtle', word: 'idle' },
  completed: { glyph: '✓', color: 'success', word: 'done' },
  failed: { glyph: '✗', color: 'error', word: 'failed' },
  killed: { glyph: '■', color: 'error', word: 'stopped' },
}

const ago = (now: number, at: number) => {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}
const k = (n: number) => (n >= 1_000_000 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
const short = (model: string) =>
  model.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/\[.*\]$/, '').replace(/-(\d)-(\d)$/, ' $1.$2')
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function describeInput(e: Record<string, unknown>) {
  for (const key of ['command', 'file_path', 'pattern', 'url', 'query', 'description', 'prompt', 'path']) {
    const value = e[key]
    if (typeof value === 'string' && value) return value
  }
  return ''
}

// ── SVG pieces ─────────────────────────────────────────────

function ringSvg(pct: number, caption: string) {
  const r = 34
  const c = 2 * Math.PI * r
  const p = Math.max(0, Math.min(100, pct))
  const color = p >= 85 ? HEX.red : p >= 60 ? HEX.amber : HEX.claude
  return `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
  <circle cx="48" cy="48" r="${r}" fill="none" stroke="${HEX.track}" stroke-width="9"/>
  <circle cx="48" cy="48" r="${r}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round"
    stroke-dasharray="${((c * p) / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 48 48)"/>
  <text x="48" y="50" text-anchor="middle" font-family="-apple-system,Segoe UI,sans-serif" font-size="19" font-weight="700" fill="${color}">${Math.round(p)}%</text>
  <text x="48" y="65" text-anchor="middle" font-family="-apple-system,Segoe UI,sans-serif" font-size="9" fill="${HEX.label}">${esc(caption)}</text>
</svg>`
}

function splitSvg(counts: Record<'haiku' | 'sonnet' | 'main', number>, width: number) {
  const total = counts.haiku + counts.sonnet + counts.main
  if (total === 0) return ''
  let x = 0
  const parts = (['haiku', 'sonnet', 'main'] as const).map(tier => {
    const w = (counts[tier] / total) * width
    const rect = w > 0 ? `<rect x="${x.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="14" fill="${TIER_HEX[tier]}"/>` : ''
    x += w
    return rect
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="14" viewBox="0 0 ${width} 14">
  <clipPath id="r"><rect width="${width}" height="14" rx="7"/></clipPath>
  <g clip-path="url(#r)"><rect width="${width}" height="14" fill="${HEX.track}"/>${parts.join('')}</g>
</svg>`
}

function tokenSvg(rows: readonly ModelTokens[], width: number) {
  if (rows.length === 0) return ''
  const max = Math.max(...rows.map(r => r.input + r.output + r.cached), 1)
  const labelW = 92
  const barW = width - labelW - 52
  const rowH = 30
  const body = rows.map((r, i) => {
    const y = i * rowH
    const seg = (n: number) => (n / max) * barW
    const a = seg(r.cached), b = seg(r.input), c = seg(r.output)
    return `<text x="0" y="${y + 12}" font-family="-apple-system,Segoe UI,sans-serif" font-size="11" font-weight="600" fill="${HEX.label}">${esc(short(r.model))}</text>
  <rect x="${labelW}" y="${y + 2}" width="${barW}" height="12" rx="6" fill="${HEX.track}"/>
  <rect x="${labelW}" y="${y + 2}" width="${a.toFixed(1)}" height="12" fill="${HEX.blue}" opacity="0.55"/>
  <rect x="${(labelW + a).toFixed(1)}" y="${y + 2}" width="${b.toFixed(1)}" height="12" fill="${HEX.blue}"/>
  <rect x="${(labelW + a + b).toFixed(1)}" y="${y + 2}" width="${c.toFixed(1)}" height="12" fill="${HEX.claude}"/>
  <text x="${width}" y="${y + 12}" text-anchor="end" font-family="-apple-system,Segoe UI,sans-serif" font-size="11" fill="${HEX.label}">${k(r.input + r.output + r.cached)}</text>`
  })
  const legendY = rows.length * rowH + 6
  const legend = [['cached', HEX.blue, 0.55], ['input', HEX.blue, 1], ['output', HEX.claude, 1]] as const
  const keys = legend.map(([name, color, op], i) =>
    `<rect x="${labelW + i * 70}" y="${legendY}" width="10" height="10" rx="2" fill="${color}" opacity="${op}"/><text x="${labelW + i * 70 + 14}" y="${legendY + 9}" font-family="-apple-system,Segoe UI,sans-serif" font-size="10" fill="${HEX.label}">${name}</text>`).join('')
  const h = legendY + 14
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}">${body.join('')}${keys}</svg>`
}

async function agentsOf($: EngineInterface): Promise<AgentInfo[]> {
  try {
    return await $.agent.list()
  } catch {
    return []
  }
}

export async function dashboardStart($: EngineInterface) {
  await $.command.register({ name: 'hub', description: 'Open the Agent hub dashboard' })
  await $.tool.register({
    name: 'open_dashboard',
    description: 'Open the Agent Hub dashboard pane beside the chat. Use when the person asks to open, show or see the dashboard, agent hub, or what agents are doing.',
    inputSchema: { type: 'object', properties: {} },
    isDeferred: false,
    isReadOnly: true,
  })
  $.clock.every(3000, () => {
    void update($, tick, n => (n + 1) % 1_000_000)
  })
  void $.ui.open({ id: PANE, title: TITLE })
}

export function dashboard(on: On) {
  on('command.run', { command: 'hub' }, async $ => {
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE, focus: true })
    return { text: isPlaced ? 'Agent hub opened.' : 'Agent hub is ready, but this app cannot show panes here.' }
  })

  on('tool.run', { tool: /^mcp__agent-hub__open_dashboard$/ }, async $ => {
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE, focus: true })
    return { result: isPlaced ? 'Agent Hub dashboard is open beside the chat.' : 'The dashboard is ready, but this app did not place the pane. The person can type /hub.' }
  })

  on('tool.call', async ($, e, next) => {
    const event: ToolEvent = {
      id: e.tool_use_id,
      tool: String(e.tool),
      agentId: e.agentId,
      summary: clip(describeInput(e as unknown as Record<string, unknown>), 80),
      isDone: false,
      isError: false,
      at: await $.clock.now(),
    }
    await update($, tools, list => [...list, event].slice(-150))
    const ran = await next(e)
    const isError = ran.deny !== undefined || ran.isError === true
    await update($, tools, list => list.map(one => (one.id === event.id ? { ...one, isDone: true, isError } : one)))
    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button, Progress } = table
    const Svg = 'Svg' in table ? table.Svg : undefined
    await read($, tick)
    const now = await $.clock.now()
    const [usage, model, turns, team, calls, routeList, routerOn, tokenRows, mail, current] = await Promise.all([
      $.session.usage(), $.session.model(), $.session.turns(), agentsOf($),
      read($, tools), read($, routes), read($, isRouterOn), read($, tokens), read($, inbox), read($, tab),
    ])

    const live = team.filter(a => a.status === 'running' || a.status === 'pending' || a.status === 'waiting')
    const pct = usage.context.percent ?? (usage.context.tokens ? (usage.context.tokens / usage.context.window) * 100 : 0)
    const cost = usage.cost ? `$${usage.cost.usd.toFixed(2)}` : '$0.00'
    const pending = calls.filter(c => !c.isDone).length
    const counts = { haiku: 0, sonnet: 0, main: 0 }
    for (const r of routeList) counts[r.tier] += 1
    const routed = counts.haiku + counts.sonnet
    const px = Math.max(220, Math.min(560, e.props.bodyColumns * 8 - 24))
    const ctxColor = pct >= 85 ? 'error' : pct >= 60 ? 'warning' : 'claude'

    // Minimized widget: one glance.
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          <Text bold color="claude">◆ {live.length} running</Text>
          <Text dimColor>ctx {Math.round(pct)}% · {cost}</Text>
        </Box>
      )
    }

    const label = (id?: string) => {
      if (!id) return 'main'
      const agent = team.find(a => a.id === id)
      return clip(agent?.name ?? agent?.description ?? agent?.label ?? id.slice(0, 6), 16)
    }

    const Section = ({ title, right }: { title: string; right?: string }) => (
      <Box justifyContent="space-between" marginTop={1}>
        <Text bold>{title}</Text>
        {right ? <Text dimColor>{right}</Text> : <Text> </Text>}
      </Box>
    )

    const Tile = ({ name, value, hint, color }: { name: string; value: string; hint?: string; color?: string }) => (
      <Box flexDirection="column" borderStyle="round" borderColor="subtle" paddingX={1} flexGrow={1} minWidth={12}>
        <Text dimColor size="caption">{name}</Text>
        <Text bold size="heading" color={color}>{value}</Text>
        {hint ? <Text dimColor size="caption">{hint}</Text> : <Text size="caption"> </Text>}
      </Box>
    )

    const ActivityRow = ({ c }: { c: ToolEvent }) => (
      <Box gap={1}>
        <Text color={c.isError ? 'error' : c.isDone ? 'success' : 'claude'}>{c.isError ? '✗' : c.isDone ? '✓' : '◌'}</Text>
        <Text color="suggestion">{label(c.agentId)}</Text>
        <Text bold>{c.tool}</Text>
        <Text dimColor wrap="truncate-end">{c.summary} · {ago(now, c.at)}</Text>
      </Box>
    )

    const AgentCard = ({ agent }: { agent: AgentInfo }) => {
      const s = STATUS[agent.status] ?? { glyph: '·', color: 'subtle', word: agent.status }
      const last = [...calls].reverse().find(c => c.agentId === agent.id)
      const steps = calls.filter(c => c.agentId === agent.id).length
      const isLive = agent.status === 'running' || agent.status === 'pending' || agent.status === 'waiting'
      return (
        <Box flexDirection="column" borderStyle="round" borderColor={isLive ? 'claude' : 'subtle'} paddingX={1}>
          <Box justifyContent="space-between">
            <Text bold wrap="truncate-end">
              <Text color={s.color}>{s.glyph}</Text> {clip(agent.name ?? agent.description ?? agent.label, 48)}
            </Text>
            <Text color={s.color}>{s.word}</Text>
          </Box>
          <Text dimColor size="caption">
            {agent.type}{agent.model ? ` · ${short(agent.model)}` : ''} · {ago(now, agent.startTime)} · {steps} tool calls
            {agent.tokenCount ? ` · ${k(agent.tokenCount)} tokens` : ''}
          </Text>
          {isLive && <Progress label="working" color="claude" />}
          {last && (
            <Text dimColor wrap="truncate-end">↳ {last.tool} {last.summary}</Text>
          )}
        </Box>
      )
    }

    const Tabs = () => (
      <Box gap={1} flexWrap="wrap" marginTop={1}>
        {([
          ['overview', 'Overview'],
          ['agents', `Agents${live.length ? ` · ${live.length}` : ''}`],
          ['activity', `Activity${pending ? ` · ${pending}` : ''}`],
          ['router', 'Router'],
        ] as const).map(([id, name]) => (
          <Button
            key={`tab-${id}`}
            label={name}
            variant={current === id ? 'primary' : 'secondary'}
            plain={current === id ? undefined : true}
            onPress={() => update($, tab, () => id as HubTab)}
          />
        ))}
      </Box>
    )

    const header = (
      <Box flexDirection="column">
        <Box justifyContent="space-between">
          <Text bold size="title" color="claude">◆ Agent Hub</Text>
          <Text color={live.length ? 'claude' : 'success'}>{live.length ? `● ${live.length} working` : '● idle'}</Text>
        </Box>
        <Text dimColor size="caption">
          {short(model)} · up {ago(now, usage.startedAt)} · router {routerOn ? 'on' : 'off'}
        </Text>
      </Box>
    )

    const overview = (
      <Box flexDirection="column">
        <Box gap={1} marginTop={1} alignItems="center">
          {Svg ? (
            <Svg source={ringSvg(pct, 'context')} alt={`Context ${Math.round(pct)}% full`} width={96} height={96} />
          ) : null}
          <Box flexDirection="column" flexGrow={1} gap={1}>
            <Box gap={1} flexWrap="wrap">
              <Tile name="COST" value={cost} hint="this session" />
              <Tile name="PROMPTS" value={String(turns)} hint={`${routed} routed cheaper`} />
              <Tile name="AGENTS" value={String(live.length)} hint={`${team.length} total`} color={live.length ? 'claude' : undefined} />
            </Box>
            {!Svg && (
              <Progress
                label="Context"
                value={pct}
                max={100}
                valueText={usage.context.tokens ? `${k(usage.context.tokens)} / ${k(usage.context.window)}` : `${Math.round(pct)}%`}
                color={ctxColor}
              />
            )}
          </Box>
        </Box>

        <Section title="Working now" right={live.length ? `${live.length} live` : undefined} />
        {live.length === 0 && <Text dimColor>No agents running. They show up here the moment one starts.</Text>}
        <Box flexDirection="column" gap={1}>
          {live.slice(0, 3).map(agent => <AgentCard agent={agent} />)}
        </Box>

        <Section title="Latest activity" right={calls.length ? `${calls.length} calls` : undefined} />
        {calls.length === 0 && <Text dimColor>Quiet so far.</Text>}
        {calls.slice(-5).reverse().map(c => <ActivityRow c={c} />)}

        {mail.length > 0 && <Section title="Messages" right={`${mail.length}`} />}
        {mail.slice(-2).map(m => (
          <Text wrap="truncate-end">
            <Text color={m.direction === 'in' ? 'suggestion' : 'subtle'}>{m.direction === 'in' ? '←' : '→'}</Text>{' '}
            <Text bold>{m.peer}</Text> <Text dimColor>{m.text}</Text>
          </Text>
        ))}
      </Box>
    )

    const agentsView = (
      <Box flexDirection="column" gap={1} marginTop={1}>
        {team.length === 0 && <Text dimColor>No subagents yet. When Claude spawns one, its card appears here with live status.</Text>}
        {[...live, ...team.filter(a => !live.includes(a)).reverse()].slice(0, 12).map(agent => <AgentCard agent={agent} />)}
      </Box>
    )

    const activityView = (
      <Box flexDirection="column">
        <Section title="Tool calls" right={`${calls.length} total · ${calls.filter(c => c.isError).length} failed`} />
        {calls.length === 0 && <Text dimColor>No tool calls yet.</Text>}
        {calls.slice(-20).reverse().map(c => <ActivityRow c={c} />)}
        <Section title="Session messages" right="/sessions · /tell" />
        {mail.length === 0 && <Text dimColor>None yet. Use /sessions to find another session, then /tell it something.</Text>}
        {mail.slice(-8).reverse().map(m => (
          <Box flexDirection="column">
            <Text>
              <Text color={m.direction === 'in' ? 'suggestion' : 'subtle'}>{m.direction === 'in' ? '← from ' : '→ to '}</Text>
              <Text bold>{m.peer}</Text> <Text dimColor>· {ago(now, m.at)}</Text>
            </Text>
            <Text dimColor wrap="truncate-end">   {m.text}</Text>
          </Box>
        ))}
      </Box>
    )

    const RouteRow = ({ r }: { r: RouteDecision }) => (
      <Box gap={1}>
        <Text bold color={r.tier === 'haiku' ? 'success' : r.tier === 'sonnet' ? 'suggestion' : 'claude'}>{short(r.model).padEnd(8)}</Text>
        <Text wrap="truncate-end">{r.prompt}</Text>
        <Text dimColor wrap="truncate-end">{r.why}</Text>
      </Box>
    )

    const routerView = (
      <Box flexDirection="column">
        <Box justifyContent="space-between" marginTop={1} alignItems="center">
          <Text bold>Model router</Text>
          <Button
            key="router-toggle"
            label={routerOn ? 'On' : 'Off'}
            variant={routerOn ? 'primary' : 'secondary'}
            onPress={async () => {
              await update($, isRouterOn, v => !v)
              await $.store.set('isRouterOn', await read($, isRouterOn))
            }}
          />
        </Box>
        <Text dimColor size="caption">Quick asks go to Haiku, everyday tasks to Sonnet, heavy work stays on {short(model)}.</Text>

        <Box gap={1} marginTop={1} flexWrap="wrap">
          {(['haiku', 'sonnet', 'main'] as const).map(t => (
            <Tile name={TIER_NAME[t].toUpperCase()} value={String(counts[t])} hint="prompts"
              color={t === 'haiku' ? 'success' : t === 'sonnet' ? 'suggestion' : 'claude'} />
          ))}
        </Box>
        {Svg && routeList.length > 0 ? (
          <Box marginTop={1}>
            <Svg source={splitSvg(counts, px)} alt={`Haiku ${counts.haiku}, Sonnet ${counts.sonnet}, Main ${counts.main}`} width={px} height={14} />
          </Box>
        ) : null}

        <Section title="Tokens by model" right="all agents" />
        {tokenRows.length === 0 && <Text dimColor>Nothing yet.</Text>}
        {Svg && tokenRows.length > 0 ? (
          <Svg source={tokenSvg(tokenRows, px)} alt={tokenRows.map(t => `${short(t.model)} ${k(t.input + t.output + t.cached)} tokens`).join(', ')} width={px} />
        ) : (
          tokenRows.map(t => {
            const all = Math.max(...tokenRows.map(x => x.input + x.output + x.cached), 1)
            return (
              <Progress label={short(t.model)} value={t.input + t.output + t.cached} max={all}
                valueText={`in ${k(t.input)} · out ${k(t.output)} · cached ${k(t.cached)}`} color="suggestion" />
            )
          })
        )}

        <Section title="Recent decisions" right={routeList.length ? `${routeList.length} prompts` : undefined} />
        {routeList.length === 0 && <Text dimColor>Send a prompt to see where it goes.</Text>}
        {routeList.slice(-8).reverse().map(r => <RouteRow r={r} />)}
        <Text dimColor size="caption">Force the next prompt: /route haiku · sonnet · main</Text>
      </Box>
    )

    return (
      <Box flexDirection="column">
        {header}
        <Tabs />
        {current === 'agents' ? agentsView : current === 'activity' ? activityView : current === 'router' ? routerView : overview}
      </Box>
    )
  })
}
