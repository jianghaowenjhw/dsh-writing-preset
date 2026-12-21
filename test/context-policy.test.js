import test from 'node:test'
import assert from 'node:assert/strict'
import { posix } from 'node:path'
import * as plugin from '../context-policy.js'

const { apply, inject, name } = plugin

const ORDERS = { PLUGIN_CLIS: 220, SUBAGENT_DELEGATION: 120 }
const MUTED = [
  'feishu:cli',
  'wecom:cli',
  'dingtalk:cli',
  'tencent-meeting:cli',
  'timeline:state',
  'timeline:maintenance',
]
const TEAM = '团队模式：任务板变更不会唤醒智能体，也不会结束 wait_agent；需要他人行动时用 send_message。'
const CHILD = '权限范围在启动时已固定：受限操作被拒后不要重复尝试，说明限制并交由上级处理。'
const PROJECT_PREFIX = '当前项目写作指引（WRITING.md，仅适用于当前目录，用户本次要求优先）：\n'
const exhausted = (current, maximum) => `委派深度已用尽（当前 ${current}，上限 ${maximum}）：不要再委派，直接完成工作。`
const withProjectPrefix = text => PROJECT_PREFIX + text

/** A tiny virtual filesystem: enough of ctx.fs for the policy, nothing more. */
class MemoryFs {
  constructor() {
    this.entries = new Map()
    this.failures = new Map()
    this.operations = []
    this.lastReadLimit = undefined
    this.containsResult = undefined
  }

  put(file, data, options = {}) {
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
    this.entries.set(file, {
      type: options.type ?? 'file',
      bytes,
      reportedSize: options.reportedSize,
    })
    return this
  }

  remove(file) {
    this.entries.delete(file)
    return this
  }

  fail(operation, key, error = new Error(`${operation} failed`)) {
    this.failures.set(`${operation}\0${key}`, error)
    return this
  }

  record(operation, key) {
    this.operations.push({ operation, key })
    const error = this.failures.get(`${operation}\0${key}`)
    if (error !== undefined) throw error
  }

  async lstat(file, options = {}, signal) {
    signal?.throwIfAborted()
    const key = posix.resolve(options.cwd ?? '/', file)
    this.record('lstat', key)
    const entry = this.entries.get(key)
    if (entry === undefined) return undefined
    return { type: entry.type, size: entry.reportedSize ?? entry.bytes.length }
  }

  async resolve(file, options = {}, signal) {
    signal?.throwIfAborted()
    const key = posix.resolve(options.cwd ?? '/', file)
    this.record('resolve', key)
    return key
  }

  contains(parent, child) {
    this.operations.push({ operation: 'contains', key: child })
    if (this.containsResult !== undefined) return this.containsResult(parent, child)
    return child === parent || child.startsWith(parent.endsWith('/') ? parent : `${parent}/`)
  }

  async readBytes(target, signal, maxBytes) {
    signal?.throwIfAborted()
    this.lastReadLimit = maxBytes
    this.record('readBytes', target)
    const entry = this.entries.get(target)
    if (entry === undefined) throw new Error(`missing ${target}`)
    return new Uint8Array(entry.bytes)
  }
}

/** Capture registrations and hooks from apply() without booting Cordis. */
function makeHarness(options = {}) {
  const fs = options.fs ?? new MemoryFs()
  const services = { ...options.services }
  const workingDirectory = options.workingDirectory ?? {
    host: () => undefined,
    get: session => session.header.cwd,
  }
  const registrations = []
  const handlers = new Map()
  const rejectContextFor = options.rejectContextFor ?? (() => false)
  const ctx = {
    fs,
    workingDirectory,
    get(serviceName) {
      return services[serviceName]
    },
    systemPrompt: {
      getContextOrder(order) {
        assert.ok(Object.hasOwn(ORDERS, order), `unexpected order name ${order}`)
        return ORDERS[order]
      },
      context(definition) {
        if (rejectContextFor(definition.name)) throw new Error(`cannot register ${definition.name}`)
        if (registrations.some(item => item.name === definition.name)) {
          throw new Error(`duplicate context ${definition.name}`)
        }
        registrations.push(definition)
        return () => {}
      },
    },
    on(event, handler) {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return () => {}
    },
  }
  apply(ctx)
  const definition = contextName => {
    const found = registrations.find(item => item.name === contextName)
    assert.ok(found, `context ${contextName} was not registered`)
    return found
  }
  const singleHandler = event => {
    const list = handlers.get(event)
    assert.equal(list?.length, 1, `expected one ${event} handler`)
    return list[0]
  }
  return {
    fs,
    services,
    workingDirectory,
    registrations,
    definition,
    guidance: agent => definition('writing:guidance').text({ agent }),
    project: agent => definition('writing:project').text({ agent }),
    runPreStep(agent, next, signal = new AbortController().signal) {
      return singleHandler('agent/pre-step')(
        { agent, signal },
        next ?? (async () => ({ kind: 'enter', messages: [] })),
      )
    },
    runAssemble(next) {
      return singleHandler('system-prompt/assemble')({}, {}, next)
    },
  }
}

function agentAt(cwd, options = {}) {
  const header = {}
  if (cwd !== undefined) header.cwd = cwd
  if (options.origin !== undefined) header.origin = options.origin
  if (options.parentSession !== undefined) header.parentSession = options.parentSession
  if (options.delegationDepth !== undefined) header.delegationDepth = options.delegationDepth
  const agentOptions = {}
  if (options.runtimeDepth !== undefined) agentOptions.subagentDepth = options.runtimeDepth
  return { session: { header }, options: agentOptions }
}

test('exports the named plugin API and registers preset-scoped empty shadows', () => {
  assert.deepEqual(Object.keys(plugin).sort(), ['apply', 'inject', 'name'])
  assert.equal(name, 'writing-preset-context-policy')
  assert.deepEqual(inject, ['systemPrompt', 'fs', 'workingDirectory'])
  assert.equal(typeof apply, 'function')

  const h = makeHarness()
  assert.deepEqual(h.registrations.map(item => item.name), [
    ...MUTED,
    'writing:guidance',
    'writing:project',
  ])
  for (const contextName of MUTED) {
    assert.deepEqual(h.definition(contextName), {
      name: contextName,
      order: ORDERS.PLUGIN_CLIS,
      required: true,
      interpolate: false,
      text: '',
    })
  }
  for (const [contextName, order] of [
    ['writing:guidance', ORDERS.SUBAGENT_DELEGATION + 1],
    ['writing:project', ORDERS.PLUGIN_CLIS + 1],
  ]) {
    const definition = h.definition(contextName)
    assert.equal(definition.order, order)
    assert.equal(definition.required, true)
    assert.equal(definition.interpolate, false)
    assert.equal(typeof definition.text, 'function')
    assert.equal(definition.text({}), '')
  }
})

test('reads only local cwd WRITING.md, keeps its text verbatim, and ignores instruction decoys', async () => {
  const fs = new MemoryFs()
  const cwd = '/workspace/book'
  const file = `${cwd}/WRITING.md`
  const text = '# 写作约束\n保留 {{cwd}}、{{model}} 与 $& 字面值。\n'
  fs.put(file, `\uFEFF${text}`)
  for (const decoy of [
    '/home/user/.dsh/AGENTS.md',
    '/home/user/.claude/CLAUDE.md',
    '/workspace/AGENTS.md',
    '/workspace/CLAUDE.md',
    `${cwd}/AGENTS.md`,
    `${cwd}/CLAUDE.md`,
    `${cwd}/chapter/AGENTS.md`,
    `${cwd}/chapter/CLAUDE.md`,
  ]) {
    fs.put(decoy, 'DECOY-INSTRUCTIONS-MUST-NOT-LEAK')
  }
  const h = makeHarness({ fs })
  const agent = agentAt(cwd)
  assert.equal(h.project(agent), '')
  await h.runPreStep(agent)
  assert.equal(h.project(agent), withProjectPrefix(text))
  assert.deepEqual(fs.operations, [
    { operation: 'lstat', key: file },
    { operation: 'resolve', key: cwd },
    { operation: 'resolve', key: file },
    { operation: 'contains', key: file },
    { operation: 'readBytes', key: file },
  ])
  assert.equal(fs.lastReadLimit, 65536)
})

test('enforces the regular UTF-8 WRITING.md byte limit and rejects unusable files', async t => {
  const file = '/work/WRITING.md'
  const exact = `a${'你'.repeat(21845)}`
  assert.equal(Buffer.byteLength(exact, 'utf8'), 65536)
  const cases = [
    {
      label: 'accepts exactly 65536 bytes including multibyte UTF-8',
      prepare(fs) { fs.put(file, exact) },
      expected: withProjectPrefix(exact),
    },
    {
      label: 'rejects 65537 bytes',
      prepare(fs) { fs.put(file, 'a'.repeat(65537)) },
      expected: '',
    },
    {
      label: 'rejects bytes above the read limit even when lstat reported a small size',
      prepare(fs) { fs.put(file, 'a'.repeat(65537), { reportedSize: 16 }) },
      expected: '',
    },
    { label: 'rejects an empty file', prepare(fs) { fs.put(file, '') }, expected: '' },
    { label: 'rejects whitespace only', prepare(fs) { fs.put(file, ' \n\t\r\n') }, expected: '' },
    {
      label: 'rejects invalid UTF-8',
      prepare(fs) { fs.put(file, Buffer.from([0x66, 0x6f, 0x80, 0x66, 0x66])) },
      expected: '',
    },
    {
      label: 'does not follow a symlink',
      prepare(fs) { fs.put(file, 'outside target', { type: 'symlink' }) },
      expected: '',
    },
    {
      label: 'ignores a directory named WRITING.md',
      prepare(fs) { fs.put(file, '', { type: 'directory' }) },
      expected: '',
    },
    { label: 'ignores a missing file', prepare() {}, expected: '' },
    {
      label: 'ignores lstat failure',
      prepare(fs) { fs.fail('lstat', file) },
      expected: '',
    },
    {
      label: 'ignores read failure',
      prepare(fs) { fs.put(file, 'draft'); fs.fail('readBytes', file) },
      expected: '',
    },
    {
      label: 'rejects a target outside the resolved root',
      prepare(fs) { fs.put(file, 'draft'); fs.containsResult = () => false },
      expected: '',
    },
  ]
  for (const item of cases) {
    await t.test(item.label, async () => {
      const fs = new MemoryFs()
      item.prepare(fs)
      const h = makeHarness({ fs })
      const agent = agentAt('/work')
      await h.runPreStep(agent)
      assert.equal(h.project(agent), item.expected)
    })
  }
})

test('refreshes on change/deletion and clears or keeps snapshots around next() outcomes', async () => {
  const fs = new MemoryFs()
  const cwd = '/work'
  const file = `${cwd}/WRITING.md`
  fs.put(file, 'first')
  const h = makeHarness({ fs })
  const agent = agentAt(cwd)
  await h.runPreStep(agent)
  assert.equal(h.project(agent), withProjectPrefix('first'))
  fs.put(file, 'second')
  assert.equal(h.project(agent), withProjectPrefix('first'))
  await h.runPreStep(agent)
  assert.equal(h.project(agent), withProjectPrefix('second'))
  fs.remove(file)
  await h.runPreStep(agent)
  assert.equal(h.project(agent), '')

  fs.put(file, 'after reject')
  const rejected = { kind: 'reject', reason: 'blocked' }
  assert.equal(await h.runPreStep(agent, async () => rejected), rejected)
  assert.equal(h.project(agent), withProjectPrefix('after reject'))

  fs.put(file, 'before throw')
  const failure = new Error('next failed')
  await assert.rejects(
    h.runPreStep(agent, async () => { throw failure }),
    error => error === failure,
  )
  assert.equal(h.project(agent), withProjectPrefix('before throw'))

  fs.fail('lstat', file, new Error('unavailable'))
  await h.runPreStep(agent)
  assert.equal(h.project(agent), '')
})

test('uses workingDirectory for local cwd and clears the snapshot for abort or a remote host', async () => {
  const fs = new MemoryFs()
  fs.put('/one/WRITING.md', 'one rules')
  fs.put('/two/WRITING.md', 'two rules')
  const wd = {
    host: () => undefined,
    get: () => '/one',
  }
  const h = makeHarness({ fs, workingDirectory: wd })
  const agent = agentAt('/unused-header-dir')
  await h.runPreStep(agent)
  assert.equal(h.project(agent), withProjectPrefix('one rules'))
  assert.ok(fs.operations.some(item => item.key === '/one/WRITING.md'))
  assert.ok(!fs.operations.some(item => item.key === '/unused-header-dir/WRITING.md'))

  wd.get = () => '/two'
  assert.equal(h.project(agent), '')
  await h.runPreStep(agent)
  assert.equal(h.project(agent), withProjectPrefix('two rules'))

  const beforeAbort = fs.operations.length
  await h.runPreStep(agent, undefined, AbortSignal.abort())
  assert.equal(h.project(agent), '')
  assert.equal(fs.operations.length, beforeAbort)

  await h.runPreStep(agent)
  assert.equal(h.project(agent), withProjectPrefix('two rules'))
  const beforeRemote = fs.operations.length
  wd.host = () => ({ id: 'ssh' })
  await h.runPreStep(agent)
  assert.equal(h.project(agent), '')
  assert.equal(fs.operations.length, beforeRemote)
})

test('isolates project snapshots by agent, including agents sharing a cwd', async () => {
  const fs = new MemoryFs()
  fs.put('/a/WRITING.md', 'A1')
  fs.put('/b/WRITING.md', 'B')
  const h = makeHarness({ fs })
  const a = agentAt('/a')
  const aSibling = agentAt('/a')
  const b = agentAt('/b')
  await h.runPreStep(a)
  assert.equal(h.project(a), withProjectPrefix('A1'))
  assert.equal(h.project(aSibling), '')
  assert.equal(h.project(b), '')
  await h.runPreStep(b)
  assert.equal(h.project(b), withProjectPrefix('B'))
  assert.equal(h.project(a), withProjectPrefix('A1'))

  fs.put('/a/WRITING.md', 'A2')
  await h.runPreStep(b)
  assert.equal(h.project(a), withProjectPrefix('A1'))
  assert.equal(h.project(b), withProjectPrefix('B'))
  await h.runPreStep(aSibling)
  assert.equal(h.project(aSibling), withProjectPrefix('A2'))
  assert.equal(h.project(a), withProjectPrefix('A1'))
  await h.runPreStep(a)
  assert.equal(h.project(a), withProjectPrefix('A2'))
  assert.equal(h.project(b), withProjectPrefix('B'))
})

test('filters only timeline-priority messages and preserves other users, team input, and decisions', async () => {
  const h = makeHarness()
  const agent = agentAt('/work')
  const message = (id, kind, text = id) => ({ id, source: { kind }, content: [{ type: 'text', text }] })
  const user = message('user', 'user', 'Timeline priority update: ordinary user text must stay')
  const priority = { ...message('priority', 'timeline-priority'), source: { kind: 'timeline-priority', form: 'notice', summary: 'P0 changed' } }
  const team = message('team', 'team-message', 'team board update')
  const peer = message('peer', 'agent-message', 'message from teammate')
  const settled = message('settled', 'subagent-settled', 'child finished')
  const runtime = { id: 'snapshot', source: { kind: 'runtime-context', form: 'snapshot', sections: [] }, content: [] }
  const lookalike = message('lookalike', 'other-timeline-priority')
  const all = [user, priority, team, peer, settled, runtime, lookalike]
  const decision = { kind: 'enter', messages: all, startsRequestSeries: true, marker: 'preserve' }
  const result = await h.runPreStep(agent, async () => decision)
  assert.notEqual(result, decision)
  assert.equal(result.kind, 'enter')
  assert.equal(result.startsRequestSeries, true)
  assert.equal(result.marker, 'preserve')
  assert.deepEqual(result.messages, [user, team, peer, settled, runtime, lookalike])
  assert.equal(result.messages[0], user)
  assert.deepEqual(decision.messages, all)
  assert.ok(result.messages.every(item => item.source.kind !== 'timeline-priority'))

  const clean = { kind: 'enter', messages: [user, team], startsRequestSeries: true }
  assert.equal(await h.runPreStep(agent, async () => clean), clean)
  const rejected = { kind: 'reject', messages: [priority], reason: 'blocked' }
  assert.equal(await h.runPreStep(agent, async () => rejected), rejected)
})

test('writes team reminders only while enabled and combines child and depth reminders', () => {
  let teamEnabled = false
  let maxDepth = 1
  const h = makeHarness({
    services: {
      agentTeams: { isEnabled: () => teamEnabled },
      subagents: { resolveMaxDepth: () => maxDepth },
    },
  })
  const root = agentAt('/work')
  const child = agentAt('/work', { origin: 'subagent', delegationDepth: 1 })
  assert.equal(h.guidance(root), '')
  assert.equal(h.guidance(child), [CHILD, exhausted(1, 1)].join('\n'))

  teamEnabled = true
  assert.equal(h.guidance(root), TEAM)
  assert.equal(h.guidance(child), [TEAM, CHILD, exhausted(1, 1)].join('\n'))
  maxDepth = 2
  assert.equal(h.guidance(child), [TEAM, CHILD].join('\n'))
  teamEnabled = false
  assert.equal(h.guidance(root), '')
  assert.equal(h.guidance(child), CHILD)

  maxDepth = 1
  assert.equal(h.guidance(child), [CHILD, exhausted(1, 1)].join('\n'))
  const deeper = agentAt('/work', { origin: 'subagent', delegationDepth: 1, runtimeDepth: 2 })
  assert.equal(h.guidance(deeper), [CHILD, exhausted(2, 1)].join('\n'))
  maxDepth = 2
  assert.equal(h.guidance(deeper), [CHILD, exhausted(2, 2)].join('\n'))
  maxDepth = undefined
  assert.equal(h.guidance(deeper), CHILD)
})

test('uses origin only for the child reminder and keeps depth notices independent', () => {
  const failing = makeHarness({
    services: {
      agentTeams: { isEnabled: () => { throw new Error('team unavailable') } },
      subagents: {
        namesOf: () => { throw new Error('namesOf must not be called') },
        resolveMaxDepth: () => 2,
      },
    },
  })
  assert.equal(failing.guidance(agentAt('/work', { origin: 'subagent' })), CHILD)
  assert.equal(failing.guidance(agentAt('/work', { parentSession: 'parent' })), '')
  assert.equal(failing.guidance(agentAt('/work', { origin: 'subagent', parentSession: 'parent' })), CHILD)

  const runtimeOnly = makeHarness({
    services: { subagents: { resolveMaxDepth: () => 1 } },
  })
  assert.equal(
    runtimeOnly.guidance(agentAt('/work', { runtimeDepth: 1 })),
    exhausted(1, 1),
  )

  const withoutServices = makeHarness()
  assert.equal(withoutServices.guidance(agentAt('/work', { origin: 'subagent' })), CHILD)
  assert.equal(withoutServices.guidance(agentAt('/work', { parentSession: 'parent', delegationDepth: 1 })), '')

  const zero = makeHarness({
    services: { subagents: { resolveMaxDepth: () => 0 } },
  })
  assert.equal(zero.guidance(agentAt('/work')), exhausted(0, 0))
})

test('dynamically shadows late unknown *:cli contexts once and never replaces a same-scope owner', async () => {
  const h = makeHarness({ rejectContextFor: contextName => contextName === 'taken:cli' })
  assert.equal(h.registrations.length, 8)

  const blockedResult = {
    contexts: [{ name: 'taken:cli', text: '/taken/bin' }],
    sections: [],
    variables: {},
  }
  assert.equal(await h.runAssemble(async () => blockedResult), blockedResult)
  assert.equal(h.registrations.length, 8)

  const late = { name: 'late:cli', text: '/late/bin' }
  const taken = { name: 'taken:cli', text: '/taken/bin' }
  const other = { name: 'team:policy', text: 'leave this alone' }
  const input = { contexts: [late, taken, other], sections: [], variables: { mode: 'writing' } }
  const result = await h.runAssemble(async () => input)
  assert.notEqual(result, input)
  assert.equal(result.contexts[0].name, 'late:cli')
  assert.equal(result.contexts[0].text, '')
  assert.notEqual(result.contexts[0], late)
  assert.equal(result.contexts[1], taken)
  assert.equal(result.contexts[2], other)
  assert.equal(result.variables, input.variables)
  assert.equal(h.registrations.length, 9)
  assert.deepEqual(h.definition('late:cli'), {
    name: 'late:cli',
    order: ORDERS.PLUGIN_CLIS,
    required: true,
    interpolate: false,
    text: '',
  })

  const later = {
    contexts: [{ name: 'late:cli', text: '/late/bin/again' }, { name: 'team:policy', text: 'keep' }],
  }
  const laterResult = await h.runAssemble(async () => later)
  assert.notEqual(laterResult, later)
  assert.equal(laterResult.contexts[0].text, '')
  assert.equal(laterResult.contexts[1], later.contexts[1])
  assert.equal(h.registrations.length, 9)
  assert.equal(await h.runAssemble(async () => laterResult), laterResult)
  assert.equal(h.registrations.length, 9)
})
