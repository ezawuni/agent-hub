import { expect, test } from 'claude-code/testing'

const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

const BAND = {
  plugin: 'agent-hub',
  component: 'AbovePrompt',
  requestId: 'band',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3, bodyColumns: 80, scroll: { offset: 0, bodyRows: 3 }, view: {} },
} as const

test('a quick question is routed to haiku', async ($, on) => {
  on('session.model', () => ({ value: 'opus' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1000, window: 200000 }, rateLimits: [] } }))
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: 'quick-question-or-chat', usage: USAGE } }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('clock.now', () => ({ value: 1000 }))
  on('model.classify', () => ({ value: 'quick-question-or-chat' }))
  let status = ''
  on('ui.status', (_, e) => { status = JSON.stringify(e); return { value: undefined } })

  await $.prompt.submit({ text: 'what does ls -la do?', origin: { kind: 'composer' } } as never)
  expect(status).toContain('router: haiku')
})

test('Improve prompt rewrites the draft and offers Undo', async ($, on) => {
  let box = 'fix bug in login'
  on('prompt.read', () => ({ value: { text: box, cursor: box.length } }))
  on('prompt.fill', (_, e) => { box = e.text; return { isFilled: true } })
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: 'Fix the login bug in auth.ts', usage: USAGE } }))

  for (const surface of ['terminal', 'desktop', 'mobile'] as const) {
    box = 'fix bug in login'
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'improve' })
    expect(box).toBe('Fix the login bug in auth.ts')
    await ui.press({ key: 'undo' })
    expect(box).toBe('fix bug in login')
    await ui.unmount()
  }
})

test('the dashboard shows agents and activity on every surface', async ($, on) => {
  on('clock.now', () => ({ value: 60_000 }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.turns', () => ({ value: 3 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 42000, window: 200000, percent: 21 }, rateLimits: [], cost: { usd: 0.42 } } }))
  on('agent.list', () => ({ value: [{ id: 'a1', description: 'Search the repo for auth code', type: 'Explore', status: 'running', kind: 'local_agent', taskStatus: 'running', label: 'Explore', startTime: 30_000, cwd: '/', model: 'claude-haiku-5-5' }] as never }))
  on('tool.call', () => ({ result: {} }))

  await $.tool.call({ tool: 'Bash', command: 'npm test' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'agent-hub', component: 'Pane', requestId: 'agent-hub', surface,
      props: { title: 'Agent hub', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
    })
    expect(await ui.find({ type: 'Text', text: /Search the repo/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /npm test/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /\$0\.42/ })).toBeDefined()
    await ui.unmount()
  }
})

const STUDIO = (surface: 'terminal' | 'desktop' | 'vscode' | 'mobile') => ({
  plugin: 'agent-hub', component: 'Pane', requestId: 'prompt-studio', surface,
  props: { title: 'Prompt studio', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
}) as const

test('in the app, Improve opens the studio and Send it submits the better prompt', async ($, on) => {
  const opened: string[] = []
  const sent: string[] = []
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('ui.open', (_, e) => { opened.push(e.id); return { value: { isPlaced: true } } })
  on('ui.close', () => ({ value: undefined }))
  on('store.get', () => ({ value: false }))
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: 'Fix the login bug on mobile Safari', usage: USAGE } }))
  on('prompt.submit', (_, e) => { sent.push(e.text); return { text: e.text } })

  for (const surface of ['desktop', 'mobile'] as const) {
    opened.length = 0
    sent.length = 0
    const band = await $.ui.mount({ ...BAND, surface })
    await band.press({ key: 'improve' })
    expect(opened).toContain('prompt-studio')
    await band.unmount()

    const pane = await $.ui.mount(STUDIO(surface))
    await pane.input({ key: 'draft', text: 'fix login thing on phone', kind: 'submit' })
    expect(await pane.find({ type: 'Text', text: /mobile Safari/ })).toBeDefined()
    await pane.press({ key: 'send' })
    expect(sent.at(-1)).toBe('Fix the login bug on mobile Safari')
    await pane.unmount()
  }
})

test('Auto-improve rewrites a typed prompt and leaves short ones alone', async ($, on) => {
  const sent: string[] = []
  on('session.messages', () => ({ value: [] }))
  on('ui.status', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1 }))
  on('model.complete', () => ({ value: { isAnswered: true, text: 'IMPROVED', usage: USAGE } }))
  on('prompt.submit', (_, e) => { sent.push(e.text); return { text: e.text } })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  await $.command.run({ command: 'route', args: 'off' } as never).catch(() => undefined)
  await $.command.run({ command: 'auto-improve', args: 'on' } as never)

  await $.prompt.submit({ text: 'please make the readme nicer and add install steps', origin: { kind: 'composer' } } as never)
  expect(sent.at(-1)).toBe('IMPROVED')
  await $.prompt.submit({ text: 'yes', origin: { kind: 'composer' } } as never)
  expect(sent.at(-1)).toBe('yes')
  await $.prompt.submit({ text: '!raw send this exactly as typed please', origin: { kind: 'composer' } } as never)
  expect(sent.at(-1)).toBe('send this exactly as typed please')
})

test('every dashboard tab draws on every surface', async ($, on) => {
  on('clock.now', () => ({ value: 90_000 }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.turns', () => ({ value: 5 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 130000, window: 200000, percent: 65 }, rateLimits: [], cost: { usd: 1.2 } } }))
  on('agent.list', () => ({ value: [
    { id: 'a1', description: 'Search the repo for auth code', type: 'Explore', status: 'running', kind: 'local_agent', taskStatus: 'running', label: 'Explore', startTime: 30_000, cwd: '/', model: 'claude-haiku-5-5', tokenCount: 12000 },
    { id: 'a2', description: 'Write tests', type: 'general-purpose', status: 'completed', kind: 'local_agent', taskStatus: 'completed', label: 'gp', startTime: 10_000, cwd: '/' },
  ] as never }))
  on('tool.call', () => ({ result: {} }))
  on('store.set', () => ({ value: undefined }))
  await $.tool.call({ tool: 'Grep', pattern: 'login', agentId: 'a1' } as never)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'agent-hub', component: 'Pane', requestId: 'agent-hub', surface,
      props: { title: 'Agent hub', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
    })
    expect(await ui.find({ type: 'Text', text: /Agent Hub/ })).toBeDefined()
    await ui.press({ key: 'tab-agents' })
    expect(await ui.find({ type: 'Text', text: /Write tests/ })).toBeDefined()
    await ui.press({ key: 'tab-activity' })
    expect(await ui.find({ type: 'Text', text: /login/ })).toBeDefined()
    await ui.press({ key: 'tab-router' })
    expect(await ui.find({ type: 'Text', text: /Model router/ })).toBeDefined()
    await ui.press({ key: 'tab-overview' })
    await ui.unmount()
  }
})
