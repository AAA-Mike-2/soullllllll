/**
 * Unit tests for dsh-research-team host half (fold + tools + continuous loop).
 * Run: node test.mjs
 */
import assert from 'node:assert';

const mod = await import('./lib/index.js');
console.log('exports:', Object.keys(mod));

let projectionDef;
let sectionDef;
const tools = {};
let subagentsStub;
let goalsStub;
const goalCalls = [];

const ctx = {
  tools: {
    register(tool) {
      tools[tool.name] = tool;
      return () => {};
    },
  },
  inject(deps, cb) {
    if (deps.includes('sessionProjections')) {
      cb({
        sessionProjections: {
          register(def) {
            projectionDef = def;
            return { stateOf() { return null; }, dispose() {} };
          },
        },
        effect(factory) { factory(); return () => {}; },
      });
    } else if (deps.includes('systemPrompt')) {
      cb({
        systemPrompt: { section(def) { sectionDef = def; return () => {}; } },
        effect(factory) { factory(); return () => {}; },
      });
    }
  },
  get(name) {
    if (name === 'subagents') return subagentsStub;
    if (name === 'goals') return goalsStub;
    return undefined;
  },
  effect() { return () => {}; },
};

goalsStub = {
  current: undefined,
  get() { return this.current; },
  create(agent, request) {
    goalCalls.push(['create', request]);
    this.current = {
      id: 'goal-1',
      revision: 1,
      objective: request.objective,
      phase: 'active',
      maxGoalRounds: request.maxGoalRounds,
      roundsStarted: 0,
      createdAt: 1,
      updatedAt: 1,
      activation: 'armed',
    };
    return this.current;
  },
  edit(agent, ref, request) {
    goalCalls.push(['edit', ref, request]);
    assert.equal(ref.revision, this.current.revision);
    this.current = { ...this.current, ...request, revision: this.current.revision + 1 };
    return this.current;
  },
  resume(agent, ref) {
    goalCalls.push(['resume', ref]);
    this.current = { ...this.current, phase: 'active', activation: 'armed', revision: this.current.revision + 1 };
    return this.current;
  },
  pause(agent, ref) {
    goalCalls.push(['pause', ref]);
    this.current = { ...this.current, phase: 'paused', activation: 'disarmed', revision: this.current.revision + 1 };
    return this.current;
  },
  clear(agent, ref) {
    goalCalls.push(['clear', ref]);
    const tombstone = { id: this.current.id, revision: this.current.revision + 1 };
    this.current = undefined;
    return tombstone;
  },
};

mod.apply(ctx);

assert.ok(projectionDef, 'projection registered');
assert.ok(sectionDef, 'systemPrompt section registered');
assert.deepEqual(Object.keys(tools).sort(), ['expert_review', 'research_goal']);
assert.ok(
  sectionDef.text({ agent: { session: { header: { origin: 'root' } } } }).includes('持续研究循环'),
  'guide text mentions continuous loop',
);
assert.equal(
  sectionDef.text({ agent: { session: { header: { origin: 'subagent' } } } }),
  '',
  'subagents get no group-chat guide',
);

// 1) Fold events.
let state = projectionDef.init({}, 0);
assert.equal(state.rounds, 0, 'init carries rounds counter');
const fold = (event) => {
  state = projectionDef.apply(state, event);
  return state;
};

const same = state;
state = fold({ type: 'turn/start', seq: 1, time: 1000, data: {} });
assert.strictEqual(state, same, 'unrelated events keep reference');

state = fold({
  type: 'user/message',
  seq: 2,
  time: 1100,
  data: { content: [{ type: 'text', text: '研究一下 A 与 B 的对比' }], source: { kind: 'user' } },
});
assert.ok(state.goal, 'user task immediately creates a provisional goal');
assert.equal(state.goal.text, '研究一下 A 与 B 的对比');
assert.equal(state.goal.status, 'active');
assert.equal(state.goal.origin, 'user');
state = fold({
  type: 'tool/call',
  seq: 3,
  time: 1200,
  data: { callId: 'call-1', name: 'research_goal', arguments: JSON.stringify({ action: 'set', goal: '完成 A/B 对比', criteria: '给出可验证结论' }) },
});
assert.equal(state.goal.text, '完成 A/B 对比', 'model research_goal set refines the goal');
assert.equal(state.goal.origin, 'model');
state = fold({
  type: 'tool/result',
  seq: 4,
  time: 1300,
  data: { message: { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: '已设定' }] } },
});
state = fold({
  type: 'tool/call',
  seq: 5,
  time: 1400,
  data: { callId: 'call-2', name: 'expert_review', arguments: JSON.stringify({ expert: '方法学专家', question: '这个对比设计合理吗？' }) },
});
state = fold({
  type: 'tool/result',
  seq: 6,
  time: 1500,
  data: { message: { role: 'tool', source: { kind: 'tool', callId: 'call-2' }, content: [{ type: 'text', text: '建议补充基线并控制变量。' }], isError: false } },
});
state = fold({
  type: 'assistant/message',
  seq: 7,
  time: 1600,
  data: { message: { role: 'assistant', content: [{ type: 'text', text: '阶段进展：已完成基线梳理。' }] } },
});
state = fold({
  type: 'tool/call',
  seq: 8,
  time: 1700,
  data: { callId: 'call-3', name: 'research_goal', arguments: JSON.stringify({ action: 'conclusion', summary: '结论：A 优于 B。' }) },
});

projectionDef.stateSchema.parse(state);
let view = projectionDef.wire.view(state);
projectionDef.wire.viewSchema.parse(view);

assert.equal(state.goal && state.goal.status, 'active', 'conclusion keeps the goal active (continuous loop)');
assert.equal(state.goal.conclusion, '结论：A 优于 B。');
assert.equal(view.messages.length, 4, 'user + expert + assistant + conclusion');

// 1a) Next-round question lands in the group chat.
state = fold({
  type: 'tool/call',
  seq: 9,
  time: 1800,
  data: { callId: 'call-4', name: 'research_goal', arguments: JSON.stringify({ action: 'next', question: '下一轮：验证 B 在边界条件下的表现。' }) },
});
view = projectionDef.wire.view(state);
assert.equal(view.messages.length, 5, 'next question appears in chat');
assert.equal(view.messages[4].kind, 'next');
assert.equal(view.goal.status, 'active');

// 1b) Automatic goal-round prompts stay out of the chat; only the round counter moves.
state = fold({
  type: 'user/message',
  seq: 10,
  time: 1900,
  data: { content: [{ type: 'text', text: '<goal_round>…</goal_round>' }], source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 } },
});
assert.equal(state.rounds, 1, 'goal round 1 counted');
assert.equal(projectionDef.wire.view(state).messages.length, 5, 'goal round prompt hidden from chat');
state = fold({
  type: 'user/message',
  seq: 11,
  time: 1950,
  data: { content: [{ type: 'text', text: '<goal_round>…</goal_round>' }], source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 2 } },
});
assert.equal(state.rounds, 2, 'goal round 2 counted');

// 1c) Built-in goal state changes are mirrored into the bubble.
state = fold({
  type: 'goal/change',
  seq: 12,
  time: 1960,
  data: {
    kind: 'goal/change',
    version: 1,
    operation: 'pause',
    goal: { id: 'goal-1', revision: 2, objective: '完成 A/B 对比', phase: 'paused', maxGoalRounds: 1000000 },
    roundsStarted: 0,
    createdAt: 1,
    updatedAt: 1960,
  },
});
assert.equal(state.goal.status, 'paused', 'built-in pause mirrors into goal bubble');
state = fold({
  type: 'goal/change',
  seq: 13,
  time: 1970,
  data: {
    kind: 'goal/change',
    version: 1,
    operation: 'resume',
    goal: { id: 'goal-1', revision: 3, objective: '完成 A/B 对比', phase: 'active', maxGoalRounds: 1000000 },
    roundsStarted: 0,
    createdAt: 1,
    updatedAt: 1970,
  },
});
assert.equal(state.goal.status, 'active', 'built-in resume mirrors into goal bubble');

// 1d) New task message replaces the finished goal; continuations do not.
state = fold({
  type: 'user/message',
  seq: 20,
  time: 2000,
  data: { content: [{ type: 'text', text: '把结论整理成 PPT' }], source: { kind: 'user' } },
});
assert.equal(state.goal.text, '把结论整理成 PPT', 'new task replaces finished goal right away');
assert.equal(state.goal.status, 'active');
assert.equal(state.goal.origin, 'user');
const afterTask = state;
state = fold({
  type: 'user/message',
  seq: 21,
  time: 2100,
  data: { content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } },
});
assert.strictEqual(state.goal.text, afterTask.goal.text, 'continuation keeps goal text');
assert.equal(state.goal.status, 'active');
assert.equal(state.messages.length, 7, 'continuation still lands in the group chat');
assert.equal(view.pending.length, 0);
// Tool calls (research_goal / expert_review) must never leak into the group chat.
assert.ok(view.messages.every((m) => m.kind !== 'tool-call'), 'no tool-call rows in chat');
assert.equal(view.messages[0].text, '研究一下 A 与 B 的对比');
assert.equal(view.messages[2].text, '阶段进展：已完成基线梳理。');

// 1e) Replaying the same durable events must be idempotent.
const beforeReplay = state;
state = fold({
  type: 'user/message',
  seq: 2,
  time: 1100,
  data: { content: [{ type: 'text', text: '研究一下 A 与 B 的对比' }], source: { kind: 'user' } },
});
assert.strictEqual(state, beforeReplay, 'replayed user/message keeps reference');
state = fold({
  type: 'tool/call',
  seq: 3,
  time: 1200,
  data: { callId: 'call-1', name: 'research_goal', arguments: JSON.stringify({ action: 'set', goal: '完成 A/B 对比', criteria: '给出可验证结论' }) },
});
assert.equal(projectionDef.wire.view(state).messages.length, 7, 'replayed goal set adds no chat row');
state = fold({
  type: 'tool/call',
  seq: 5,
  time: 1400,
  data: { callId: 'call-2', name: 'expert_review', arguments: JSON.stringify({ expert: '方法学专家', question: '这个对比设计合理吗？' }) },
});
assert.equal(Object.keys(state.pending).length, 0, 'replayed expert call after its result stays settled');

// 1f) A turn that ends while an expert call is pending must clear pending.
state = fold({
  type: 'tool/call',
  seq: 30,
  time: 2200,
  data: { callId: 'call-9', name: 'expert_review', arguments: JSON.stringify({ expert: '方法学专家', question: '中断测试' }) },
});
assert.equal(Object.keys(state.pending).length, 1);
const interrupted = fold({ type: 'turn/end', seq: 31, time: 2300, data: { reason: { kind: 'aborted' } } });
assert.equal(Object.keys(interrupted.pending).length, 0, 'turn/end clears pending');
assert.equal(projectionDef.wire.view(interrupted).messages.length, 8, 'interrupted note added');
assert.equal(projectionDef.wire.view(interrupted).messages[7].kind, 'interrupted');
state = interrupted;

// 1g) A fresh session can adopt a goal/change before any user message.
let fresh = projectionDef.init({}, 0);
fresh = projectionDef.apply(fresh, {
  type: 'goal/change',
  seq: 1,
  time: 10,
  data: {
    kind: 'goal/change',
    version: 1,
    operation: 'create',
    goal: { id: 'goal-2', revision: 1, objective: '持续研究目标：X', phase: 'active', maxGoalRounds: 1000000 },
    roundsStarted: 0,
    createdAt: 1,
    updatedAt: 10,
  },
});
assert.equal(fresh.goal.text, '持续研究目标：X');
assert.equal(fresh.goal.status, 'active');
assert.equal(fresh.goal.origin, 'goal');

// 2) research_goal tool arms the built-in goal loop.
const rootAgent = { id: 'a1', session: { header: { origin: 'root' } } };
const goalOut = await tools.research_goal.execute({ action: 'set', goal: 'G', criteria: 'C' }, { agent: rootAgent });
assert.equal(goalOut.ok, true);
assert.ok(goalOut.text.includes('自动续研循环已启动'), goalOut.text);
assert.ok(goalsStub.current.objective.includes('持续研究目标：G'));
assert.ok(goalsStub.current.objective.includes('成功标准：C'));
assert.equal(goalsStub.current.maxGoalRounds, 1000000);

const goalOut2 = await tools.research_goal.execute({ action: 'set', goal: 'G2', criteria: 'C2' }, { agent: rootAgent });
assert.ok(goalOut2.text.includes('自动续研循环已启动'), goalOut2.text);
assert.equal(goalCalls.filter((c) => c[0] === 'edit').length, 1, 'second set edits the existing goal');
assert.ok(goalsStub.current.objective.includes('持续研究目标：G2'));

const nextOut = await tools.research_goal.execute({ action: 'next', question: '下一轮问题' }, { agent: rootAgent });
assert.equal(nextOut.ok, true);
const conclusionOut = await tools.research_goal.execute({ action: 'conclusion', summary: '本轮结论' }, { agent: rootAgent });
assert.ok(conclusionOut.text.includes('持续研究循环仍在运行'));

await tools.research_goal.execute({ action: 'pause' }, { agent: rootAgent });
assert.equal(goalsStub.current.phase, 'paused');
await tools.research_goal.execute({ action: 'resume' }, { agent: rootAgent });
assert.equal(goalsStub.current.phase, 'active');
assert.equal(goalsStub.current.activation, 'armed');
await tools.research_goal.execute({ action: 'clear' }, { agent: rootAgent });
assert.equal(goalsStub.current, undefined);

const blocked = await tools.research_goal.execute({ action: 'set', goal: 'G' }, { agent: { session: { header: { origin: 'subagent' } } } });
assert.equal(blocked.ok, false);

// 3) expert_review tool with stub subagent.
let started;
subagentsStub = {
  async startActivation(spec) {
    started = spec;
    return {
      result: Promise.resolve({ output: [{ type: 'text', text: '专家意见文本' }] }),
      dispose: async () => {},
    };
  },
};
const expertOut = await tools.expert_review.execute(
  { expert: '反方审稿人', question: '结论可靠吗？', context: '证据', focus: '样本量' },
  { agent: { id: 'a1', session: { header: { origin: 'root' } } }, signal: new AbortController().signal },
);
assert.equal(expertOut.ok, true);
assert.equal(expertOut.text, '专家意见文本');
assert.equal(started.provider, 'spawn');
assert.equal(started.delivery, 'caller');

// Expert children cannot spawn more experts.
const childOut = await tools.expert_review.execute(
  { expert: 'x', question: 'y' },
  { agent: { session: { header: { origin: 'subagent' } } } },
);
assert.equal(childOut.ok, false);

console.log('ALL TESTS PASSED');
