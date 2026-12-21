/**
 * dsh-research-team — host half.
 *
 * Adds two tools to the main research agent:
 *   - research_goal : pin the expected goal, publish progress, publish a conclusion.
 *   - expert_review : spawn an expert subagent (provider "spawn") that reviews the
 *                     current work in its own child session and returns advice.
 *
 * All state is derived from the durable session log by a session projection
 * (`researchTeam`) — no new session event types are introduced. The projected
 * view is pushed to the Web client, which renders a goal bubble plus a
 * WeChat-style group chat in the `conversation.input.dock` slot above the
 * composer. Expert child sessions stay off the main transcript; only the
 * messages below appear in the group chat.
 */
export const name = 'dsh-research-team';
export const inject = ['tools'];

const PROJECTION_KEY = 'researchTeam';
const MAX_MESSAGES = 200;

// The projection registry only calls `.parse(value)` on stateSchema and
// wire.viewSchema (see dsh-session-projection / dsh-session-data). Using a
// dependency-free pass-through keeps the plugin loadable from a file:// entry
// without a node_modules tree, and the fold below is the single source of the
// shapes.
const SCHEMA = { parse: (value) => value };

/** Concatenate the text blocks of a content-block list. */
function textOfContent(content) {
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') out += block.text;
  }
  return out.trim();
}

/** Parse tool arguments whether the log stored a JSON string or an object. */
function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

/** Extract callId / text / failure flag from a tool/result event payload. */
function resultInfo(data) {
  const message = data && data.message;
  let callId = '';
  if (message && message.source && message.source.kind === 'tool') {
    callId = String(message.source.callId ?? '');
  }
  if (!callId && message && message.toolCallId) callId = String(message.toolCallId);
  const content = message && Array.isArray(message.content) ? message.content : [];
  if (!callId) {
    for (const block of content) {
      if (block && block.toolCallId) {
        callId = String(block.toolCallId);
        break;
      }
    }
  }
  const failed =
    (data && data.error !== undefined) ||
    (message && message.isError === true) ||
    content.some((block) => block && block.isError === true);
  return { callId, text: textOfContent(content), failed };
}

function appendMessage(messages, message) {
  // Idempotent: replaying the same durable event must not duplicate rows.
  if (messages.some((row) => row && row.id === message.id)) return messages;
  return [...messages, message].slice(-MAX_MESSAGES);
}

function applyGoalCall(state, seq, args, time) {
  const action = typeof args.action === 'string' ? args.action : '';
  const goalText = typeof args.goal === 'string' ? args.goal.trim() : '';
  const criteria = typeof args.criteria === 'string' ? args.criteria.trim() : '';
  const summary = typeof args.summary === 'string' ? args.summary.trim() : '';

  if (action === 'set') {
    if (!goalText) return state;
    return {
      ...state,
      goal: { id: 'g' + seq, text: goalText, criteria, status: 'active', updatedAt: time, origin: 'model' },
    };
  }
  if (action === 'progress') {
    if (!summary) return state;
    const messages = appendMessage(state.messages, {
      id: 'g' + seq,
      role: 'research',
      name: '研究员',
      text: summary,
      time,
      kind: 'progress',
    });
    if (messages === state.messages) return state;
    const goal = state.goal ? { ...state.goal, updatedAt: time } : state.goal;
    return { ...state, messages, goal };
  }
  if (action === 'conclusion') {
    if (!summary) return state;
    const messages = appendMessage(state.messages, {
      id: 'g' + seq,
      role: 'research',
      name: '研究员',
      text: summary,
      time,
      kind: 'conclusion',
    });
    if (messages === state.messages) return state;
    const goal = state.goal
      ? { ...state.goal, status: 'done', updatedAt: time, conclusion: summary }
      : state.goal;
    return { ...state, messages, goal };
  }
  if (action === 'clear') {
    if (!state.goal) return state;
    return { ...state, goal: null };
  }
  return state;
}

function applyExpertCall(state, args, callId, time) {
  if (!callId) return state;
  if (state.pending[callId]) return state;
  if (state.messages.some((row) => row && row.callId === callId)) return state;
  const expert = (typeof args.expert === 'string' && args.expert.trim()) || '专家';
  const question = typeof args.question === 'string' ? args.question.trim() : '';
  return {
    ...state,
    pending: {
      ...state.pending,
      [callId]: { expert: expert.slice(0, 40), question: question.slice(0, 300), time },
    },
  };
}

/**
 * Pure fold over the durable session log. Returns the same reference when an
 * event does not affect the group chat.
 */
function foldEvent(state, event) {
  const type = event && event.type;
  const seq = typeof event.seq === 'number' ? event.seq : 0;
  const time = typeof event.time === 'number' ? event.time : 0;
  const data = event && event.data;

  if (type === 'user/message') {
    if (!data || !data.source || data.source.kind !== 'user') return state;
    const text = textOfContent(data.content);
    if (!text) return state;
    const messageId = 'e' + seq;
    // Replaying a durable event is a no-op; never let an old message reset a
    // goal that a later model call has already refined.
    if (state.messages.some((row) => row && row.id === messageId)) return state;
    const messages = appendMessage(state.messages, {
      id: messageId,
      role: 'user',
      name: '用户',
      text,
      time,
      kind: 'user',
    });
    // 发布新任务即同步更新预期目标：用户每发来一条新任务（非“继续/好”等承接语、
    // 非 / 指令），气泡立刻以任务原文作为临时预期目标；模型随后可用
    // research_goal set 细化目标与成功标准。
    if (isNewTaskMessage(text)) {
      return {
        ...state,
        messages,
        goal: {
          id: 'u' + seq,
          text: clip(text, 2000),
          criteria: '',
          status: 'active',
          updatedAt: time,
          origin: 'user',
        },
      };
    }
    if (messages === state.messages) return state;
    return { ...state, messages };
  }

  if (type === 'assistant/message') {
    const message = data && data.message ? data.message : data;
    const text = textOfContent(message && message.content);
    if (!text) return state;
    const messages = appendMessage(state.messages, {
      id: 'e' + seq,
      role: 'research',
      name: '研究员',
      text,
      time,
    });
    if (messages === state.messages) return state;
    return { ...state, messages };
  }

  if (type === 'tool/call') {
    const toolName = data && data.name;
    if (toolName !== 'research_goal' && toolName !== 'expert_review') return state;
    const args = parseArgs(data.arguments !== undefined ? data.arguments : data.args);
    if (toolName === 'research_goal') return applyGoalCall(state, seq, args, time);
    return applyExpertCall(state, args, String((data && data.callId) ?? ''), time);
  }

  if (type === 'tool/result') {
    const info = resultInfo(data);
    if (!info.callId) return state;
    const pendingEntry = state.pending[info.callId];
    if (!pendingEntry) return state;
    const pendingNext = { ...state.pending };
    delete pendingNext[info.callId];
    if (state.messages.some((row) => row && row.callId === info.callId)) {
      return { ...state, pending: pendingNext };
    }
    const text =
      info.text || (info.failed ? '（专家评审调用失败）' : '（专家未给出文字意见）');
    return {
      ...state,
      messages: appendMessage(state.messages, {
        id: 'r' + seq,
        role: 'expert',
        name: pendingEntry.expert,
        text,
        time,
        kind: 'review',
        callId: info.callId,
      }),
      pending: pendingNext,
    };
  }

  if (type === 'turn/end') {
    const callIds = Object.keys(state.pending);
    if (callIds.length === 0) return state;
    // A turn that ends while an expert call is still pending means the call was
    // interrupted/aborted and its tool/result will never arrive. Drop the
    // pending entry and leave a short note so the chat does not hang on
    // "正在研判".
    let messages = state.messages;
    for (const callId of callIds) {
      const entry = state.pending[callId];
      messages = appendMessage(messages, {
        id: 'x' + seq + ':' + callId,
        role: 'expert',
        name: entry.expert,
        text: '（专家评审已中断，未返回意见）',
        time,
        kind: 'interrupted',
        callId,
      });
    }
    return { ...state, messages, pending: {} };
  }

  return state;
}

const CONTINUATIONS = new Set([
  '继续', '接着', '接着做', '继续做', '继续吧', '继续啊', '然后', '然后呢', '下一步', '接着来',
  '好', '好的', '好吧', '行', '行吧', '可以', '嗯', '嗯嗯', '对', '是的', '谢谢', '多谢', '收到',
  '明白', '了解', 'ok', 'okay', 'yes', 'continue', 'goon', 'goahead', '完成了吗', '好了吗',
]);

/** 判断一条用户消息是否是新任务（而不是“继续/好的”等承接语、或 / 指令）。 */
function isNewTaskMessage(text) {
  const compact = String(text)
    .replace(/[\s\u3000]+/g, '')
    .replace(/[!！。.,，?？~～…]+$/g, '')
    .toLowerCase();
  if (!compact) return false;
  if (compact.startsWith('/')) return false;
  return !CONTINUATIONS.has(compact);
}

const PROJECTION_HANDLE = {
  key: PROJECTION_KEY,
  stateVersion: 1,
  stateSchema: SCHEMA,
  wire: {
    viewSchema: SCHEMA,
    view(state) {
      return {
        goal: state.goal,
        messages: state.messages,
        pending: Object.keys(state.pending).map((callId) => ({
          callId,
          ...state.pending[callId],
        })),
      };
    },
    summary: false,
  },
  init() {
    return { goal: null, messages: [], pending: {} };
  },
  apply: foldEvent,
};

const GUIDE_TEXT = `## 研究小组工作方式

你需要借助研究小组把研究过程透明化，让用户始终看到预期目标，并与专家评审互动。
可用工具：
- research_goal：管理【预期目标】与群聊里的进展播报。
  - action="set"：设置预期目标。在第一轮回答用户之前调用，goal 写清楚本次要达成的目标，criteria 写清楚怎样算成功。
  - action="progress"：每取得一个阶段性进展或阶段性结论时调用，summary 写清楚推进了什么、目前确认了什么。
  - action="conclusion"：研究结束时调用，summary 写最终结论（可含关键依据与结论边界）。
  - action="clear"：仅在用户要求取消或更换课题目标时调用。
- expert_review：召请一位专家评审（可并行召请多位不同方向的专家）。expert 写专家角色（如“方法学专家”“反方审稿人”），question 写清要评审的问题，context 提供必要的背景与当前结论，focus 可选。
  使用时机：设定目标后、每个关键阶段结束时至少召请一次评审；遇到证据不足、路线拿不准或你准备下结论前，先让专家挑战你的结论。收到专家意见后请采纳、反驳或解释，必要时继续研究，并把进展通过 research_goal 同步到群聊。
规则：
- 群聊会展示用户消息、你的文字回复、research_goal 播报和专家评审，不展示具体工具调用。
- 用户每发来一条新任务（非“继续/好的”等承接语）时，预期目标气泡会立刻以任务原文作为临时目标；你必须在第一次调用工具前先 research_goal action="set" 给出清晰的预期目标与成功标准（每次用户发起新任务都要重新 set，不要沿用上一任务的目标）。
- 研究结束时必须 research_goal action="conclusion"；只要用户发了新任务，就按新任务重新 set → progress → conclusion。
- 专家评审调用可能耗时较长，请等待结果并利用评审意见。`;

function isSubagent(agent) {
  return Boolean(agent && agent.session && agent.session.header && agent.session.header.origin === 'subagent');
}

function errorText(error) {
  const text = error && error.message ? error.message : String(error);
  return text.length > 300 ? text.slice(0, 300) + '…' : text;
}

function clip(value, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function buildExpertPrompt(expert, question, context, focus) {
  const parts = [
    `你是研究小组里的专家，角色是「${expert}」。请对主研究员的当前工作进行评审并给出具体、可执行的建议。`,
    '',
    '评审问题：',
    question,
  ];
  const ctxText = clip(context, 12000);
  if (ctxText) parts.push('', '背景材料：', ctxText);
  const focusText = clip(focus, 2000);
  if (focusText) parts.push('', '评审重点：', focusText);
  parts.push(
    '',
    '要求：',
    '1. 直接以文字回复，给出明确的判断、证据或推理依据，以及下一步建议；',
    '2. 不要调用工具，不要询问澄清问题；',
    '3. 结构清晰，控制在 400 字以内。',
  );
  return parts.join('\n');
}

const GOAL_TOOL = {
  name: 'research_goal',
  description:
    'Manage the pinned expected goal and broadcast research progress/conclusions to the research group chat. Actions: set (define expected goal before research), progress (publish a milestone or interim conclusion), conclusion (publish the final conclusion), clear (remove the goal only on user request).',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['set', 'progress', 'conclusion', 'clear'],
        description: 'set / progress / conclusion / clear',
      },
      goal: { type: 'string', description: 'For action=set: the expected goal to display.' },
      criteria: { type: 'string', description: 'For action=set: what counts as success.' },
      summary: {
        type: 'string',
        description: 'For action=progress or action=conclusion: the progress or conclusion text to show in the group chat.',
      },
    },
    required: ['action'],
  },
  output: {
    schema: {
      type: 'object',
      properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
      required: ['ok', 'text'],
    },
    render: (_args, value) => [
      { type: 'text', text: String(value && value.text !== undefined ? value.text : '') },
    ],
  },
  timeoutMs: 30000,
  isConcurrencySafe: () => false,
  async execute(args, exec) {
    const input = args && typeof args === 'object' ? args : {};
    const action = String(input.action ?? '');
    if (isSubagent(exec && exec.agent)) {
      return { ok: false, text: '研究小组工具仅在主研究员会话中可用。' };
    }
    if (action === 'set') {
      const goal = clip(input.goal, 2000);
      if (!goal) return { ok: false, text: '设置目标需要提供 goal。' };
      return { ok: true, text: `已设定预期目标：${goal}` };
    }
    if (action === 'progress') {
      if (!clip(input.summary, 6000)) return { ok: false, text: '发布进展需要提供 summary。' };
      return { ok: true, text: '已把进展同步到研究小组群聊。' };
    }
    if (action === 'conclusion') {
      if (!clip(input.summary, 16000)) return { ok: false, text: '发布结论需要提供 summary。' };
      return { ok: true, text: '已把结论同步到研究小组群聊并标记目标达成。' };
    }
    if (action === 'clear') {
      return { ok: true, text: '已清除预期目标。' };
    }
    return { ok: false, text: '无效的 action，可用：set / progress / conclusion / clear。' };
  },
};

function makeExpertTool(ctx) {
  return {
  name: 'expert_review',
  description:
    'Spawn an expert subagent (a separate agent) to review the current research work and return actionable advice. The expert runs in its own child session; its tool calls are not shown in the group chat, only its final advisory message appears there.',
  parameters: {
    type: 'object',
    properties: {
      expert: {
        type: 'string',
        description: 'Expert role, e.g. "方法学专家", "反方审稿人", "领域专家".',
      },
      question: {
        type: 'string',
        description: 'What you want the expert to review or answer.',
      },
      context: {
        type: 'string',
        description: 'Relevant background: goal, current findings, evidence, plan.',
      },
      focus: {
        type: 'string',
        description: 'Optional review focus.',
      },
    },
    required: ['expert', 'question'],
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        expert: { type: 'string' },
        text: { type: 'string' },
      },
      required: ['ok', 'expert', 'text'],
    },
    render: (_args, value) => [
      {
        type: 'text',
        text:
          (value && value.expert ? `【${value.expert}】\n` : '') +
          String(value && value.text !== undefined ? value.text : ''),
      },
    ],
  },
  timeoutMs: 600000,
  isConcurrencySafe: () => true,
  async execute(args, exec) {
    const input = args && typeof args === 'object' ? args : {};
    const expert = clip(input.expert, 40) || '专家';
    const question = clip(input.question, 4000);
    if (!question) {
      return { ok: false, expert, text: '（缺少评审问题，未召请专家）' };
    }
    const agent = exec && exec.agent;
    if (!agent) {
      return { ok: false, expert, text: '（无法获取调用者会话，专家评审不可用）' };
    }
    if (isSubagent(agent)) {
      return { ok: false, expert, text: '（专家子会话不能再召请专家）' };
    }
    const subagents = ctx.get('subagents');
    if (!subagents || typeof subagents.startActivation !== 'function') {
      return { ok: false, expert, text: '（子智能体服务不可用，无法召请专家）' };
    }
    const promptText = buildExpertPrompt(expert, question, input.context, input.focus);
    let activation;
    try {
      activation = await subagents.startActivation({
        provider: 'spawn',
        label: expert,
        prompt: [{ type: 'text', text: promptText }],
        parent: agent,
        signal: exec.signal,
        delivery: 'caller',
      });
    } catch (error) {
      return { ok: false, expert, text: `（无法召请专家「${expert}」：${errorText(error)}）` };
    }
    try {
      const result = await activation.result;
      const text =
        textOfContent(result && result.output) ||
        textOfContent(result && result.lastAssistantMessage) ||
        '（专家未给出文字意见）';
      return { ok: true, expert, text };
    } catch (error) {
      return { ok: false, expert, text: `（专家「${expert}」评审失败：${errorText(error)}）` };
    } finally {
      try {
        if (activation && typeof activation.dispose === 'function') await activation.dispose();
      } catch {
        // 结算后的清理失败不应覆盖评审结果。
      }
    }
  },
  };
}

export function apply(ctx) {
  // Session projection → Web client view. Same registration pattern as
  // dsh-working-activity (sync disposer / handle / thenable handle).
  ctx.inject(['sessionProjections'], (projectionCtx) => {
    const registry = projectionCtx.sessionProjections;
    if (!registry || typeof registry.register !== 'function') return;
    let active = true;
    let syncDisposer;
    let handle;
    const registration = registry.register(PROJECTION_HANDLE);
    if (typeof registration === 'function') syncDisposer = registration;
    projectionCtx.effect?.(() => () => {
      active = false;
      const current = handle;
      handle = undefined;
      if (current && typeof current.dispose === 'function') {
        void Promise.resolve(current.dispose()).catch(() => {});
      } else if (syncDisposer !== undefined) {
        void Promise.resolve(syncDisposer()).catch(() => {});
      }
    }, 'dsh-research-team projection handle');
    if (registration && typeof registration.stateOf === 'function') {
      handle = registration;
    } else if (registration && typeof registration.then === 'function') {
      Promise.resolve(registration).then(
        (resolvedHandle) => {
          if (!active) {
            if (resolvedHandle && typeof resolvedHandle.dispose === 'function') {
              void Promise.resolve(resolvedHandle.dispose()).catch(() => {});
            }
            return;
          }
          if (resolvedHandle && typeof resolvedHandle.stateOf === 'function') {
            handle = resolvedHandle;
          }
        },
        () => {},
      );
    }
  });

  // Group-chat instructions for the main researcher only.
  ctx.inject(['systemPrompt'], (promptCtx) => {
    promptCtx.systemPrompt.section({
      name: 'dsh-research-team:guide',
      order: 65,
      interpolate: false,
      text: (context) => {
        if (isSubagent(context && context.agent)) return '';
        return GUIDE_TEXT;
      },
    });
  });

  ctx.tools.register(GOAL_TOOL);
  ctx.tools.register(makeExpertTool(ctx));
}
