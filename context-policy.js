/**
 * Writing-preset context policy: quiet connector/timeline runtime context,
 * local project instructions, and task-relevant collaboration reminders.
 */

export const name = 'writing-preset-context-policy';

export const inject = ['systemPrompt', 'fs', 'workingDirectory'];

const MUTED_CONTEXTS = [
  'feishu:cli',
  'wecom:cli',
  'dingtalk:cli',
  'tencent-meeting:cli',
  'timeline:state',
  'timeline:maintenance',
];

const WRITING_FILE = 'WRITING.md';
const MAX_WRITING_BYTES = 65536;
const PROJECT_PREFIX = '当前项目写作指引（WRITING.md，仅适用于当前目录，用户本次要求优先）：\n';
const TIMELINE_PRIORITY = 'timeline-priority';

/** The session's local directory, or undefined while a non-local host is selected. */
function localDirectory(ctx, agent) {
  const session = agent?.session;
  if (session === undefined) return undefined;
  if (ctx.workingDirectory.host(session) !== undefined) return undefined;
  return ctx.workingDirectory.get(session);
}

async function readWritingFile(fs, cwd, signal) {
  const info = await fs.lstat(WRITING_FILE, { cwd }, signal);
  if (info?.type !== 'file' || info.size === 0 || info.size > MAX_WRITING_BYTES) return '';

  const [root, target] = await Promise.all([
    fs.resolve('.', { cwd, signal }),
    fs.resolve(WRITING_FILE, { cwd, signal }),
  ]);
  if (!fs.contains(root, target)) return '';

  const bytes = await fs.readBytes(target, signal, MAX_WRITING_BYTES);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_WRITING_BYTES) return '';
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return text.trim().length === 0 ? '' : text;
}

/** Short reminders only when a collaboration fact changes what the agent should do. */
function collaborationGuidance(ctx, agent) {
  const lines = [];
  let teamEnabled = false;
  try {
    teamEnabled = ctx.get('agentTeams')?.isEnabled(agent) === true;
  } catch {
    // An independently resumed child has no live team root.
  }
  if (teamEnabled) {
    lines.push('团队模式：任务板变更不会唤醒智能体，也不会结束 wait_agent；需要他人行动时用 send_message。');
  }
  if (agent.session.header.origin === 'subagent') {
    lines.push('权限范围在启动时已固定：受限操作被拒后不要重复尝试，说明限制并交由上级处理。');
  }
  const maxDepth = ctx.get('subagents')?.resolveMaxDepth();
  if (maxDepth !== undefined) {
    const depth = Math.max(agent.session.header.delegationDepth ?? 0, agent.options.subagentDepth ?? 0);
    if (depth >= maxDepth) {
      lines.push(`委派深度已用尽（当前 ${depth}，上限 ${maxDepth}）：不要再委派，直接完成工作。`);
    }
  }
  return lines.join('\n');
}

/**
 * Register the preset-scoped shadows, request hooks, and runtime context.
 * @param {object} ctx - Cordis context carrying systemPrompt, fs, and workingDirectory.
 */
export function apply(ctx) {
  const projects = new WeakMap();
  const cliOrder = ctx.systemPrompt.getContextOrder('PLUGIN_CLIS');
  const delegationOrder = ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION');
  const muted = new Set();
  const attemptedCli = new Set();

  function registerEmpty(contextName) {
    attemptedCli.add(contextName);
    ctx.systemPrompt.context({
      name: contextName,
      order: cliOrder,
      required: true,
      interpolate: false,
      text: '',
    });
    muted.add(contextName);
  }

  for (const contextName of MUTED_CONTEXTS) registerEmpty(contextName);

  ctx.systemPrompt.context({
    name: 'writing:guidance',
    order: delegationOrder + 1,
    required: true,
    interpolate: false,
    text: ({ agent } = {}) => agent === undefined ? '' : collaborationGuidance(ctx, agent),
  });

  ctx.systemPrompt.context({
    name: 'writing:project',
    order: cliOrder + 1,
    required: true,
    interpolate: false,
    text: ({ agent } = {}) => {
      if (agent === undefined) return '';
      const cwd = localDirectory(ctx, agent);
      if (cwd === undefined) return '';
      const cached = projects.get(agent);
      return cached !== undefined && cached.cwd === cwd ? PROJECT_PREFIX + cached.text : '';
    },
  });

  async function refreshProject(agent, signal) {
    const cwd = localDirectory(ctx, agent);
    if (cwd === undefined || signal?.aborted === true) {
      projects.delete(agent);
      return;
    }
    let text = '';
    try {
      text = await readWritingFile(ctx.fs, cwd, signal);
    } catch {
      // Absent, unreadable, oversized, or undecodable instructions contribute nothing.
    }
    if (signal?.aborted === true || localDirectory(ctx, agent) !== cwd) {
      projects.delete(agent);
      return;
    }
    if (text.length > 0) projects.set(agent, { cwd, text });
    else projects.delete(agent);
  }

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    try {
      await refreshProject(agent, signal);
    } catch {
      projects.delete(agent);
    }

    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    const messages = decision.messages.filter(message => message.source.kind !== TIMELINE_PRIORITY);
    return messages.length === decision.messages.length ? decision : { ...decision, messages };
  });

  // Best-effort shadow for connector CLIs loaded after this preset. Registration
  // stays in this plugin's scope; a same-scope owner is never replaced.
  const dynamicCli = new Set();
  ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const result = await next();
    for (const entry of result.contexts) {
      const contextName = entry.name;
      if (contextName.length <= 4 || !contextName.endsWith(':cli')) continue;
      if (muted.has(contextName) || attemptedCli.has(contextName)) continue;
      try {
        registerEmpty(contextName);
        dynamicCli.add(contextName);
      } catch {
        // Another registration already owns this name in the same scope.
      }
    }
    if (dynamicCli.size === 0) return result;
    let changed = false;
    const contexts = result.contexts.map(entry => {
      if (!dynamicCli.has(entry.name) || entry.text === '') return entry;
      changed = true;
      return { ...entry, text: '' };
    });
    return changed ? { ...result, contexts } : result;
  });
}
