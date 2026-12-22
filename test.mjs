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
let handleState;
let guardFn;
const statusHandlers = [];
const webRoutes = [];
let agentsStub = {
  get(id) { return this.byId && this.byId.get(id); },
  list() { return this.byId ? [...this.byId.values()] : []; },
  byId: new Map(),
};

const ctx = {
  tools: {
    register(tool) {
      tools[tool.name] = tool;
      return () => {};
    },
    guard(fn) {
      guardFn = fn;
      return () => {};
    },
  },
  inject(deps, cb) {
    if (deps.includes('sessionProjections')) {
      cb({
        sessionProjections: {
          register(def) {
            projectionDef = def;
            return { stateOf() { return handleState; }, dispose() {} };
          },
        },
        effect(factory) { factory(); return () => {}; },
      });
    } else if (deps.includes('systemPrompt')) {
      cb({
        systemPrompt: { section(def) { sectionDef = def; return () => {}; } },
        effect(factory) { factory(); return () => {}; },
      });
    } else if (deps.includes('webServer')) {
      cb({
        webServer: {
          register(route) {
            webRoutes.push(route);
            return () => {};
          },
        },
        effect(factory) { factory(); return () => {}; },
      });
    }
  },
  get(name) {
    if (name === 'subagents') return subagentsStub;
    if (name === 'goals') return goalsStub;
    if (name === 'agents') return agentsStub;
    return undefined;
  },
  effect() { return () => {}; },
  on(event, fn) {
    if (event === 'agent/status') statusHandlers.push(fn);
    return () => {};
  },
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
assert.deepEqual(Object.keys(tools).sort(), ['expert_review', 'frontier_radar', 'research_direction', 'research_goal']);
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
assert.equal(fresh.goal.text, 'X', 'continuous-loop wording is split back into the bubble text');
assert.equal(fresh.goal.criteria, '');
assert.equal(fresh.goal.status, 'active');
assert.equal(fresh.goal.origin, 'goal');

// 1h) A new task sets the round base; in-task wording tweaks do not; rows cap by code point.
state = fold({
  type: 'user/message',
  seq: 40,
  time: 2400,
  data: { content: [{ type: 'text', text: '新目标' }], source: { kind: 'user' } },
});
assert.equal(state.goal.origin, 'user');
assert.equal(projectionDef.wire.view(state).rounds, 0, 'new task resets displayed rounds');
state = fold({
  type: 'tool/call',
  seq: 41,
  time: 2450,
  data: { callId: 'call-10', name: 'research_goal', arguments: JSON.stringify({ action: 'set', goal: '新目标', criteria: 'C' }) },
});
assert.equal(state.goal.text, '新目标');
assert.equal(projectionDef.wire.view(state).rounds, 0);
state = fold({
  type: 'user/message',
  seq: 42,
  time: 2500,
  data: { content: [{ type: 'text', text: 'x' }], source: { kind: 'goal', goalId: 'g', revision: 1, round: 3 } },
});
assert.equal(projectionDef.wire.view(state).rounds, 1, 'round 3 after new task shows as round 1');
state = fold({
  type: 'tool/call',
  seq: 43,
  time: 2550,
  data: { callId: 'call-11', name: 'research_goal', arguments: JSON.stringify({ action: 'set', goal: '新目标（细化）', criteria: 'C2' }) },
});
assert.equal(state.goal.text, '新目标（细化）');
assert.equal(projectionDef.wire.view(state).rounds, 1, 'in-task wording tweak keeps the displayed round');
// A new task that happens to reuse the current goal text still restarts the display.
state = fold({
  type: 'user/message',
  seq: 44,
  time: 2600,
  data: { content: [{ type: 'text', text: '新目标（细化）' }], source: { kind: 'user' } },
});
assert.equal(state.goal.origin, 'user');
state = fold({
  type: 'tool/call',
  seq: 45,
  time: 2650,
  data: { callId: 'call-12', name: 'research_goal', arguments: JSON.stringify({ action: 'set', goal: '新目标（细化）', criteria: 'C2' }) },
});
assert.equal(projectionDef.wire.view(state).rounds, 0);
state = fold({
  type: 'user/message',
  seq: 46,
  time: 2700,
  data: { content: [{ type: 'text', text: 'x' }], source: { kind: 'goal', goalId: 'g', revision: 1, round: 4 } },
});
assert.equal(projectionDef.wire.view(state).rounds, 1, 'same-text new task restarts display at round 1');
state = fold({
  type: 'assistant/message',
  seq: 47,
  time: 2800,
  data: { message: { role: 'assistant', content: [{ type: 'text', text: 'A'.repeat(20000) }] } },
});
const longMsg = projectionDef.wire.view(state).messages.slice(-1)[0];
assert.equal(longMsg.text.length, 8001, 'assistant message capped at 8000 + ellipsis');
state = fold({
  type: 'assistant/message',
  seq: 48,
  time: 2850,
  data: { message: { role: 'assistant', content: [{ type: 'text', text: '😀'.repeat(9000) }] } },
});
const emojiMsg = projectionDef.wire.view(state).messages.slice(-1)[0];
assert.equal(Array.from(emojiMsg.text).length, 8001, 'emoji message capped by code point');
assert.ok(emojiMsg.text.endsWith('…'), 'ellipsis appended');

// 1i) A newly created built-in goal restarts round numbering at 1.
state = fold({
  type: 'goal/change',
  seq: 49,
  time: 2900,
  data: {
    kind: 'goal/change',
    version: 1,
    operation: 'create',
    goal: { id: 'goal-3', revision: 1, objective: '新目标（细化）', phase: 'active', maxGoalRounds: 1000000 },
    roundsStarted: 0,
    createdAt: 1,
    updatedAt: 2900,
  },
});
assert.equal(projectionDef.wire.view(state).rounds, 0, 'new built-in goal restarts display');
state = fold({
  type: 'user/message',
  seq: 50,
  time: 2950,
  data: { content: [{ type: 'text', text: '<goal_round>' }], source: { kind: 'goal', goalId: 'goal-3', revision: 1, round: 1 } },
});
assert.equal(projectionDef.wire.view(state).rounds, 1, 'first round of new built-in goal shows as round 1');

// 1j) Goal-round prompts and external goal edits keep the bubble aligned with the driven objective.
const roundPrompt = (objective, round) =>
  `<goal_round>\nObjective: ${JSON.stringify(objective)}\nRound: ${round}/1000000\n\nContinue working.`;
let synced = projectionDef.apply(projectionDef.init({}, 0), {
  type: 'user/message',
  seq: 1,
  time: 100,
  data: {
    content: [{ type: 'text', text: roundPrompt('持续研究目标：目标一\n成功标准：标准一\n工作方式：持续推进', 1) }],
    source: { kind: 'goal', goalId: 'g1', revision: 1, round: 1 },
  },
});
assert.equal(synced.goal.text, '目标一', 'goal round syncs the bubble text when no goal was set');
assert.equal(synced.goal.criteria, '标准一', 'goal round syncs the criteria');
assert.equal(synced.goal.origin, 'goal');
assert.equal(projectionDef.wire.view(synced).rounds, 1);
assert.equal(projectionDef.wire.view(synced).messages.length, 0, 'goal round prompt stays out of the group chat');
// The driver's Objective changed (e.g. edited outside research_goal) and the model never called set.
synced = projectionDef.apply(synced, {
  type: 'user/message',
  seq: 2,
  time: 200,
  data: {
    content: [{ type: 'text', text: roundPrompt('持续研究目标：目标二\n成功标准：标准二\n工作方式：持续推进', 2) }],
    source: { kind: 'goal', goalId: 'g1', revision: 2, round: 2 },
  },
});
assert.equal(synced.goal.text, '目标二', 'round prompt reflects an externally changed objective');
assert.equal(synced.goal.criteria, '标准二');
assert.equal(projectionDef.wire.view(synced).rounds, 2);
// JSON escaping inside the Objective (quotes, punctuation used by the guide).
synced = projectionDef.apply(synced, {
  type: 'user/message',
  seq: 3,
  time: 300,
  data: {
    content: [{ type: 'text', text: roundPrompt('持续研究目标：用 action="next" 推进\n成功标准：含"引号"的判据\n工作方式：x', 3) }],
    source: { kind: 'goal', goalId: 'g1', revision: 3, round: 3 },
  },
});
assert.equal(synced.goal.text, '用 action="next" 推进', 'escaped quotes are decoded');
assert.equal(synced.goal.criteria, '含"引号"的判据');
// A bare legacy prompt without an Objective line still only counts the round.
const beforeLegacy = synced;
synced = projectionDef.apply(synced, {
  type: 'user/message',
  seq: 4,
  time: 400,
  data: { content: [{ type: 'text', text: '<goal_round>' }], source: { kind: 'goal', goalId: 'g1', revision: 4, round: 4 } },
});
assert.equal(synced.goal.text, beforeLegacy.goal.text, 'legacy prompt leaves the goal untouched');
assert.equal(synced.goal.criteria, beforeLegacy.goal.criteria);
assert.equal(projectionDef.wire.view(synced).rounds, 4);
// A goal/change edit with the continuous-loop wording keeps text/criteria aligned too.
synced = projectionDef.apply(synced, {
  type: 'goal/change',
  seq: 5,
  time: 500,
  data: {
    kind: 'goal/change',
    version: 1,
    operation: 'edit',
    goal: { id: 'g1', revision: 5, objective: '持续研究目标：外部改写\n成功标准：外部标准\n工作方式：x', phase: 'active', maxGoalRounds: 1000000 },
    roundsStarted: 4,
    createdAt: 1,
    updatedAt: 500,
  },
});
assert.equal(synced.goal.text, '外部改写', 'external goal edit syncs the bubble text');
assert.equal(synced.goal.criteria, '外部标准');
assert.equal(projectionDef.apply(synced, {
  type: 'user/message',
  seq: 6,
  time: 600,
  data: { content: [{ type: 'text', text: roundPrompt('持续研究目标：目标一\n成功标准：标准一\n工作方式：持续推进', 5) }], source: { kind: 'goal', goalId: 'g1', revision: 6, round: 5 } },
}).goal.text, '目标一', 'a later round can sync back');
// Fresh session adopting a plain (non-plugin) goal objective.
const plain = projectionDef.apply(projectionDef.init({}, 0), {
  type: 'user/message',
  seq: 1,
  time: 100,
  data: {
    content: [{ type: 'text', text: roundPrompt('普通目标', 1) }],
    source: { kind: 'goal', goalId: 'g2', revision: 1, round: 1 },
  },
});
assert.equal(plain.goal.text, '普通目标', 'plain objective is kept as bubble text');
assert.equal(plain.goal.criteria, '');

// 1k) 0.3.3 guards: goal-round parse variants, round reset on goal change,
// origin=user protection and emoji-safe goal truncation.
let guarded = projectionDef.init({}, 0);
guarded = projectionDef.apply(guarded, {
  type: 'user/message',
  seq: 1,
  time: 100,
  data: {
    content: [{ type: 'text', text: `<goal_round>\nRound: 1/1000000\nObjective: ${JSON.stringify('持续研究目标：目标甲\n成功标准：标准甲\n工作方式：x')}\n</goal_round>` }],
    source: { kind: 'goal', goalId: 'gA', revision: 1, round: 1 },
  },
});
assert.equal(guarded.goal.text, '目标甲', 'Objective not on the first line is parsed');
assert.equal(guarded.goal.criteria, '标准甲');
guarded = projectionDef.apply(guarded, {
  type: 'user/message',
  seq: 2,
  time: 200,
  data: {
    content: [{ type: 'text', text: `<goal_round>\nObjective: ${JSON.stringify('旧目标')}\n</goal_round>\n<goal_round>\nObjective: ${JSON.stringify('持续研究目标：目标乙\n成功标准：标准乙\n工作方式：x')}\n</goal_round>` }],
    source: { kind: 'goal', goalId: 'gA', revision: 2, round: 2 },
  },
});
assert.equal(guarded.goal.text, '目标乙', 'the last <goal_round> block wins');
assert.equal(guarded.goal.criteria, '标准乙');
guarded = projectionDef.apply(guarded, {
  type: 'user/message',
  seq: 3,
  time: 300,
  data: { content: [{ type: 'text', text: '<goal_round>\nObjective: "broken\n</goal_round>' }], source: { kind: 'goal', goalId: 'gA', revision: 3, round: 3 } },
});
assert.equal(guarded.goal.text, '目标乙', 'malformed Objective keeps the previous goal');
assert.equal(projectionDef.wire.view(guarded).rounds, 3, 'the round still moves');
guarded = projectionDef.apply(guarded, {
  type: 'user/message',
  seq: 4,
  time: 400,
  data: { content: [{ type: 'text', text: '<goal_round>' }], source: { kind: 'goal', goalId: 'gB', revision: 1, round: 5 } },
});
assert.equal(projectionDef.wire.view(guarded).rounds, 1, 'new goalId without create restarts the displayed round');
guarded = projectionDef.apply(guarded, {
  type: 'user/message',
  seq: 5,
  time: 500,
  data: { content: [{ type: 'text', text: '<goal_round>' }], source: { kind: 'goal', goalId: 'gB', revision: 2, round: 6 } },
});
assert.equal(projectionDef.wire.view(guarded).rounds, 2, 'rounds continue for the same goalId');
guarded = projectionDef.apply(guarded, {
  type: 'user/message',
  seq: 6,
  time: 600,
  data: { content: [{ type: 'text', text: '用户的新任务' }], source: { kind: 'user' } },
});
assert.equal(guarded.goal.origin, 'user');
guarded = projectionDef.apply(guarded, {
  type: 'goal/change',
  seq: 7,
  time: 700,
  data: { kind: 'goal/change', version: 1, operation: 'pause', goal: { id: 'gB', revision: 3, objective: '旧目标', phase: 'paused', maxGoalRounds: 1000000 }, roundsStarted: 6, createdAt: 1, updatedAt: 700 },
});
assert.equal(guarded.goal.text, '用户的新任务', 'origin=user bubble is not overwritten by goal/change');
assert.equal(guarded.goal.criteria, '');
assert.equal(guarded.goal.status, 'paused', 'status still mirrors the built-in goal');
guarded = projectionDef.apply(guarded, {
  type: 'goal/change',
  seq: 8,
  time: 800,
  data: { kind: 'goal/change', version: 1, operation: 'create', goal: { id: 'gC', revision: 1, objective: '持续研究目标：新目标\n成功标准：新标准\n工作方式：x', phase: 'active', maxGoalRounds: 1000000 }, roundsStarted: 0, createdAt: 1, updatedAt: 800 },
});
assert.equal(guarded.goal.text, '新目标', 'goal/change create syncs a new objective');
assert.equal(guarded.goal.criteria, '新标准');
assert.equal(projectionDef.wire.view(guarded).rounds, 0);
const emojiGoal = '😀'.repeat(2500);
guarded = projectionDef.apply(guarded, {
  type: 'tool/call',
  seq: 9,
  time: 900,
  data: { callId: 'call-20', name: 'research_goal', arguments: JSON.stringify({ action: 'set', goal: emojiGoal, criteria: emojiGoal }) },
});
assert.equal(Array.from(guarded.goal.text).length, 2001, 'goal capped at 2000 code points + ellipsis');
assert.ok(guarded.goal.text.endsWith('…'));
assert.equal(Array.from(guarded.goal.criteria).length, 2001, 'criteria capped at 2000 code points + ellipsis');

// 2) research_goal tool arms the built-in goal loop.
const rootAgent = { id: 'a1', session: { id: 's1', header: { origin: 'root' } } };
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

// 2b) Hard guard stops built-in update_goal from ending a research-team loop.
assert.equal(typeof guardFn, 'function', 'update_goal guard registered');
const completeCall = {
  name: 'update_goal',
  agent: rootAgent,
  arguments: { goal_id: 'goal-1', revision: 1, action: 'complete' },
};
await tools.research_goal.execute({ action: 'set', goal: 'G', criteria: 'C' }, { agent: rootAgent });
const denied = guardFn(completeCall);
assert.ok(typeof denied === 'string' && denied.includes('research_goal'), 'complete denied while loop armed');
assert.ok(
  guardFn({ ...completeCall, arguments: { ...completeCall.arguments, action: 'blocked' } }),
  'blocked denied while loop armed',
);
assert.equal(
  guardFn({ ...completeCall, arguments: { ...completeCall.arguments, action: 'edit' } }),
  undefined,
  'edit still allowed',
);
assert.equal(
  guardFn({ ...completeCall, arguments: { ...completeCall.arguments, action: 'pause' } }),
  undefined,
  'pause still allowed',
);
assert.equal(
  guardFn({ ...completeCall, agent: { session: { header: { origin: 'subagent' } } } }),
  undefined,
  'subagents are not guarded',
);
assert.equal(guardFn({ ...completeCall, name: 'todo_write' }), undefined, 'other tools are not guarded');
const savedGoal = goalsStub.current;
goalsStub.current = { ...savedGoal, id: 'other-goal', objective: '普通目标' };
assert.equal(guardFn(completeCall), undefined, 'non-research goals are not guarded');
goalsStub.current = { ...savedGoal, objective: '被改写过的普通目标' };
assert.ok(
  typeof guardFn(completeCall) === 'string',
  'goal id binding still protects a research goal after its objective is reworded',
);
goalsStub.current = savedGoal;
await tools.research_goal.execute({ action: 'pause' }, { agent: rootAgent });
assert.ok(
  typeof guardFn(completeCall) === 'string',
  'paused research goal is still protected from complete',
);
await tools.research_goal.execute({ action: 'clear' }, { agent: rootAgent });
assert.equal(guardFn(completeCall), undefined, 'cleared goal is not guarded');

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
handleState = state;
const expertOut = await tools.expert_review.execute(
  { expert: '反方审稿人', question: '结论可靠吗？', context: '证据', focus: '样本量' },
  { agent: { id: 'a1', session: { header: { origin: 'root' } } }, signal: new AbortController().signal },
);
assert.equal(expertOut.ok, true);
assert.equal(expertOut.text, '专家意见文本');
assert.equal(started.provider, 'spawn');
assert.equal(started.delivery, 'caller');
assert.ok(started.prompt[0].text.includes('当前研究状态（自动附带）'), 'expert prompt carries auto research context');
assert.ok(started.prompt[0].text.includes('新目标'), 'auto context includes current goal');

// Expert children cannot spawn more experts.
const childOut = await tools.expert_review.execute(
  { expert: 'x', question: 'y' },
  { agent: { session: { header: { origin: 'subagent' } } } },
);
assert.equal(childOut.ok, false);

// 4) 0.3.4 safety valve: zero-progress streaks, auto-pause notice and resume reset.
const applyEv = (s, e) => projectionDef.apply(s, e);
const goalRoundEvent = (seq, round, goalId = 'gV') => ({
  type: 'user/message',
  seq,
  time: 10 + seq * 10,
  data: {
    content: [{ type: 'text', text: '<goal_round>' }],
    source: { kind: 'goal', goalId, revision: 1, round },
  },
});
const turnEndEvent = (seq) => ({
  type: 'turn/end',
  seq,
  time: 10 + seq * 10,
  data: { reason: { kind: 'completed' } },
});
let valve = projectionDef.init({}, 0);
valve = applyEv(valve, {
  type: 'user/message',
  seq: 1,
  time: 10,
  data: { content: [{ type: 'text', text: '持续改进研究小组' }], source: { kind: 'user' } },
});
assert.equal(valve.progress.streak, 0, 'new task starts with a clean streak');
valve = applyEv(valve, goalRoundEvent(2, 1));
assert.equal(valve.progress.round, 1, 'goal round 1 starts a fresh round tracker');
assert.equal(valve.progress.evaluated, false);
valve = applyEv(valve, {
  type: 'tool/call',
  seq: 3,
  time: 40,
  data: { callId: 'c1', name: 'read_file', arguments: '{}' },
});
assert.equal(valve.progress.work, false, 'tool call alone is pending work');
valve = applyEv(valve, {
  type: 'tool/result',
  seq: 4,
  time: 45,
  data: { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }], isError: false } },
});
assert.equal(valve.progress.work, true, 'successful substantive tool result marks work');
valve = applyEv(valve, turnEndEvent(5));
assert.equal(valve.progress.streak, 0, 'substantive work resets the streak');
assert.equal(valve.progress.round, 0, 'turn/end closes the round tracker');
assert.equal(valve.progress.work, false);
valve = applyEv(valve, goalRoundEvent(6, 2));
valve = applyEv(valve, turnEndEvent(7));
assert.equal(valve.progress.streak, 1, 'empty round increments the streak');
valve = applyEv(valve, goalRoundEvent(8, 3));
valve = applyEv(valve, turnEndEvent(9));
valve = applyEv(valve, goalRoundEvent(10, 4));
valve = applyEv(valve, turnEndEvent(11));
assert.equal(valve.progress.streak, 3, 'three empty rounds reach the limit');
assert.equal(projectionDef.wire.view(valve).progress.streak, 3);
assert.equal(projectionDef.wire.view(valve).progress.limit, 3);
valve = applyEv(valve, {
  type: 'goal/change',
  seq: 11,
  time: 200,
  data: {
    kind: 'goal/change',
    version: 1,
    operation: 'pause',
    goal: { id: 'gV', revision: 2, objective: '持续研究目标：持续改进研究小组', phase: 'paused', maxGoalRounds: 1000000 },
    roundsStarted: 4,
    createdAt: 1,
    updatedAt: 200,
  },
});
assert.equal(valve.progress.autoPaused, true, 'pause at the limit is marked auto-paused');
assert.equal(projectionDef.wire.view(valve).goal.status, 'paused');
const valveView = projectionDef.wire.view(valve);
assert.equal(valveView.progress.autoPaused, true);
const systemMsg = valveView.messages[valveView.messages.length - 1];
assert.equal(systemMsg.role, 'system', 'auto-pause posts a centered notice');
assert.ok(systemMsg.text.includes('已自动暂停'), systemMsg.text);
valve = applyEv(valve, {
  type: 'goal/change',
  seq: 12,
  time: 210,
  data: {
    kind: 'goal/change',
    version: 1,
    operation: 'resume',
    goal: { id: 'gV', revision: 3, objective: '持续研究目标：持续改进研究小组', phase: 'active', maxGoalRounds: 1000000 },
    roundsStarted: 4,
    createdAt: 1,
    updatedAt: 210,
  },
});
assert.equal(valve.goal.status, 'active');
assert.equal(valve.progress.streak, 0, 'resume clears the streak');
assert.equal(valve.progress.autoPaused, false);
const valveView2 = projectionDef.wire.view(valve);
assert.ok(valveView2.messages[valveView2.messages.length - 1].text.includes('研究循环已恢复'));
// A manual pause below the limit is NOT marked as auto-paused.
let manual = projectionDef.init({}, 0);
manual = applyEv(manual, {
  type: 'goal/change',
  seq: 1,
  time: 10,
  data: {
    kind: 'goal/change',
    version: 1,
    operation: 'create',
    goal: { id: 'gM', revision: 1, objective: '持续研究目标：手动暂停测试', phase: 'active', maxGoalRounds: 1000000 },
    roundsStarted: 1,
    createdAt: 1,
    updatedAt: 10,
  },
});
manual = applyEv(manual, {
  type: 'goal/change',
  seq: 2,
  time: 20,
  data: {
    kind: 'goal/change',
    version: 1,
    operation: 'pause',
    goal: { id: 'gM', revision: 2, objective: '持续研究目标：手动暂停测试', phase: 'paused', maxGoalRounds: 1000000 },
    roundsStarted: 1,
    createdAt: 1,
    updatedAt: 20,
  },
});
assert.equal(manual.progress.autoPaused, false, 'manual pause is not auto-pause');
assert.equal(projectionDef.wire.view(manual).messages.length, 0, 'manual pause adds no system notice');

// 5) Duplicate next questions and bookkeeping calls do not count as fresh progress.
let dup = projectionDef.init({}, 0);
dup = applyEv(dup, {
  type: 'user/message',
  seq: 1,
  time: 10,
  data: { content: [{ type: 'text', text: '新研究课题' }], source: { kind: 'user' } },
});
dup = applyEv(dup, goalRoundEvent(2, 1, 'gD'));
dup = applyEv(dup, {
  type: 'tool/call',
  seq: 3,
  time: 40,
  data: { callId: 'n1', name: 'research_goal', arguments: JSON.stringify({ action: 'next', question: '如何提升长文本准确率？' }) },
});
assert.equal(dup.progress.newQuestion, true, 'fresh next question counts');
assert.equal(dup.progress.duplicateQuestion, false);
dup = applyEv(dup, turnEndEvent(4));
assert.equal(dup.progress.streak, 0, 'fresh next question resets the streak');
dup = applyEv(dup, goalRoundEvent(5, 2, 'gD'));
dup = applyEv(dup, {
  type: 'tool/call',
  seq: 6,
  time: 70,
  data: { callId: 'n2', name: 'research_goal', arguments: JSON.stringify({ action: 'next', question: '如何提升长文本准确率' }) },
});
assert.equal(dup.progress.duplicateQuestion, true, 'reworded duplicate is detected');
assert.equal(dup.progress.newQuestion, false);
dup = applyEv(dup, turnEndEvent(7));
assert.equal(dup.progress.streak, 1, 'duplicate next question does not reset the streak');
const atDupEnd = dup;
assert.strictEqual(projectionDef.apply(atDupEnd, turnEndEvent(7)), atDupEnd, 'replayed turn/end keeps reference');
let bk = projectionDef.init({}, 0);
bk = applyEv(bk, { type: 'tool/call', seq: 1, time: 10, data: { callId: 'b1', name: 'todo_write', arguments: '{}' } });
assert.equal(bk.progress.work, false, 'bookkeeping tool does not count as work');
bk = applyEv(bk, { type: 'tool/call', seq: 2, time: 20, data: { callId: 'b2', name: 'read_file', arguments: '{}' } });
assert.equal(bk.progress.work, false, 'pending call does not yet mark work');
bk = applyEv(bk, {
  type: 'tool/result',
  seq: 3,
  time: 25,
  data: { message: { role: 'tool', toolCallId: 'b2', content: [{ type: 'text', text: 'ok' }], isError: false } },
});
assert.equal(bk.progress.work, true, 'successful substantive result marks work');

// 6) Tool next warns on duplicate; host auto-pause pauses the built-in goal at idle.
handleState = {
  goal: null,
  rounds: 0,
  roundBase: 0,
  roundGoalId: '',
  messages: [],
  pending: {},
  progress: { ...projectionDef.init({}, 0).progress, seenQuestions: ['下一轮问题'] },
};
const dupOut = await tools.research_goal.execute({ action: 'next', question: '下一轮问题' }, { agent: rootAgent });
assert.ok(dupOut.text.includes('重复'), dupOut.text);
handleState = {
  goal: { id: 'goal-1', text: 'G', criteria: 'C', status: 'active', updatedAt: 1, origin: 'goal' },
  rounds: 1,
  roundBase: 0,
  roundGoalId: '',
  messages: [],
  pending: {},
  progress: { ...projectionDef.init({}, 0).progress, streak: 3, evaluated: true, round: 0 },
};
goalsStub.current = {
  id: 'goal-1',
  revision: 7,
  objective: '持续研究目标：G',
  phase: 'active',
  activation: 'armed',
  maxGoalRounds: 1000000,
  roundsStarted: 3,
};
assert.ok(statusHandlers.length > 0, 'agent/status listener registered');
statusHandlers[0]({ agent: rootAgent, status: 'idle' });
assert.equal(goalsStub.current.phase, 'paused', 'idle at the streak limit pauses the built-in goal');
assert.ok(
  goalCalls.some((call) => call[0] === 'pause' && call[1] && call[1].revision === 7),
  'pause called with the current goal ref',
);
goalsStub.current = {
  ...savedGoal,
  id: 'goal-1',
  revision: 8,
  objective: '持续研究目标：G',
  phase: 'active',
  activation: 'armed',
  maxGoalRounds: 1000000,
  roundsStarted: 3,
};
handleState = { ...handleState, progress: { ...projectionDef.init({}, 0).progress, streak: 2 } };
statusHandlers[0]({ agent: rootAgent, status: 'idle' });
assert.equal(goalsStub.current.phase, 'active', 'below the limit the loop keeps running');

// 7) 0.4.0 frontier radar, direction ledger and expert modes.
let radarState = projectionDef.init({}, 0);
radarState = applyEv(radarState, {
  type: 'tool/call',
  seq: 1,
  time: 100,
  data: {
    callId: 'r1',
    name: 'frontier_radar',
    arguments: JSON.stringify({
      action: 'set',
      trends: [
        { title: '长上下文注意力压缩', why: '主流路线转向稀疏/检索增强', source: 'arXiv 2025' },
        { title: '长上下文注意力压缩', why: '重复条目应被去重' },
      ],
    }),
  },
});
assert.equal(radarState.frontier.trends.length, 1, 'frontier trends dedupe by title');
assert.equal(radarState.frontier.trends[0].title, '长上下文注意力压缩');
radarState = applyEv(radarState, {
  type: 'tool/call',
  seq: 2,
  time: 200,
  data: {
    callId: 'r2',
    name: 'frontier_radar',
    arguments: JSON.stringify({ action: 'add', trend: { title: '状态空间模型', why: '线性复杂度' } }),
  },
});
assert.equal(radarState.frontier.trends.length, 2, 'frontier add appends');
assert.equal(projectionDef.wire.view(radarState).frontier.trends.length, 2, 'frontier projected to client');
const radarOut = await tools.frontier_radar.execute({ action: 'add', trends: [{ title: 'T' }] }, { agent: rootAgent });
assert.equal(radarOut.ok, true);
const radarSub = await tools.frontier_radar.execute({ action: 'add', trends: [{ title: 'T' }] }, { agent: { session: { header: { origin: 'subagent' } } } });
assert.equal(radarSub.ok, false, 'subagent cannot write frontier radar');

let dirState = projectionDef.init({}, 0);
dirState = applyEv(dirState, {
  type: 'tool/call',
  seq: 1,
  time: 100,
  data: {
    callId: 'd1',
    name: 'research_direction',
    arguments: JSON.stringify({
      action: 'propose',
      title: '稀疏注意力+检索混合架构',
      why: '兼顾精度与成本',
      evidence: '论文 A 2025',
      feasibility: 4,
      novelty: 5,
      proposedBy: '领域前沿专家',
    }),
  },
});
assert.equal(dirState.directions.length, 1, 'direction proposed');
assert.equal(dirState.directions[0].feasibility, 4);
assert.equal(dirState.directions[0].novelty, 5);
assert.equal(dirState.directions[0].status, 'open');
assert.equal(dirState.messages.length, 1, 'direction announced in group chat');
assert.equal(dirState.messages[0].kind, 'direction');
assert.equal(dirState.messages[0].role, 'expert');
assert.ok(dirState.messages[0].text.includes('【新研究方向】'));
dirState = applyEv(dirState, {
  type: 'tool/call',
  seq: 2,
  time: 200,
  data: { callId: 'd2', name: 'research_direction', arguments: JSON.stringify({ action: 'adopt', title: '稀疏注意力+检索混合架构' }) },
});
assert.equal(dirState.directions[0].status, 'adopted', 'direction adopt marks status');
assert.equal(projectionDef.wire.view(dirState).directions[0].status, 'adopted');
const dirOut = await tools.research_direction.execute({ action: 'propose', title: 'X' }, { agent: rootAgent });
assert.equal(dirOut.ok, true);
const dirSub = await tools.research_direction.execute({ action: 'propose', title: 'X' }, { agent: { session: { header: { origin: 'subagent' } } } });
assert.equal(dirSub.ok, false, 'subagent cannot write direction ledger');

let modeStarted;
subagentsStub = {
  async startActivation(spec) {
    modeStarted = spec;
    return { result: Promise.resolve({ output: [{ type: 'text', text: '新方向：Y' }] }), dispose: async () => {} };
  },
};
handleState = dirState;
const proposeOut = await tools.expert_review.execute(
  { expert: '领域前沿专家', question: '提出新方向', mode: 'propose' },
  { agent: { id: 'a1', session: { header: { origin: 'root' } } }, signal: new AbortController().signal },
);
assert.equal(proposeOut.ok, true);
assert.ok(modeStarted.prompt[0].text.includes('主动提出'), 'propose mode prompt guides direction proposals');
assert.ok(modeStarted.prompt[0].text.includes('web_search'), 'propose mode allows literature search');

// 8) 0.5.0: review gate, expert direction auto-registration, similarity dedupe,
//    live system-prompt status and projection version bump.
assert.equal(projectionDef.stateVersion, 2, '0.5.0 bumps the projection state version');

// 8a) A completed expert review marks the current round as reviewed.
let gate = projectionDef.init({}, 0);
gate = applyEv(gate, {
  type: 'tool/call',
  seq: 1,
  time: 100,
  data: { callId: 'rev-1', name: 'expert_review', arguments: JSON.stringify({ expert: '方法学专家', question: '评审' }) },
});
assert.equal(gate.progress.reviewed, false, 'pending review does not mark reviewed');
gate = applyEv(gate, {
  type: 'tool/result',
  seq: 2,
  time: 200,
  data: { message: { role: 'tool', source: { kind: 'tool', callId: 'rev-1' }, content: [{ type: 'text', text: '建议补充基线。' }], isError: false } },
});
assert.equal(gate.progress.reviewed, true, 'successful expert review marks reviewed');
gate = applyEv(gate, {
  type: 'tool/call',
  seq: 3,
  time: 300,
  data: { callId: 'rev-2', name: 'expert_review', arguments: JSON.stringify({ expert: '反方审稿人', question: '反驳' }) },
});
gate = applyEv(gate, {
  type: 'tool/result',
  seq: 4,
  time: 400,
  data: { message: { role: 'tool', source: { kind: 'tool', callId: 'rev-2' }, content: [{ type: 'text', text: '调用失败' }], isError: true } },
});
assert.equal(gate.progress.reviewed, true, 'failed review does not clear an existing review');
// Round end counts a missed review when nothing was reviewed.
let miss = projectionDef.init({}, 0);
miss = applyEv(miss, {
  type: 'user/message',
  seq: 1,
  time: 100,
  data: { content: [{ type: 'text', text: '研究课题' }], source: { kind: 'user' } },
});
miss = applyEv(miss, { type: 'turn/end', seq: 2, time: 200, data: {} });
assert.equal(miss.progress.missedReviewStreak, 0, 'no goal round yet: missed streak untouched');
miss = applyEv(miss, {
  type: 'user/message',
  seq: 3,
  time: 300,
  data: { content: [{ type: 'text', text: '<goal_round>Objective: 研究课题</goal_round>' }], source: { kind: 'goal', goalId: 'g1', revision: 1, round: 1 } },
});
miss = applyEv(miss, { type: 'turn/end', seq: 4, time: 400, data: {} });
assert.equal(miss.progress.missedReviewStreak, 1, 'round without review increments missed streak');

// 8b) Expert directions block auto-registers into the ledger.
let auto = projectionDef.init({}, 0);
const expertAnswer = [
  '建议关注两个方向。',
  '```directions',
  '[{"title":"稀疏注意力+检索混合架构","why":"兼顾精度与成本","evidence":"论文 A 2025","feasibility":4,"novelty":5}]',
  '```',
].join('\n');
auto = applyEv(auto, {
  type: 'tool/call',
  seq: 1,
  time: 100,
  data: { callId: 'auto-1', name: 'expert_review', arguments: JSON.stringify({ expert: '领域前沿专家', question: '提新方向', mode: 'propose' }) },
});
auto = applyEv(auto, {
  type: 'tool/result',
  seq: 2,
  time: 200,
  data: { message: { role: 'tool', source: { kind: 'tool', callId: 'auto-1' }, content: [{ type: 'text', text: expertAnswer }], isError: false } },
});
assert.equal(auto.directions.length, 1, 'directions block auto-registers a direction');
assert.equal(auto.directions[0].proposedBy, '领域前沿专家', 'auto direction keeps the expert as proposer');
assert.equal(auto.directions[0].feasibility, 4);
assert.ok(auto.messages.some((row) => row.kind === 'direction'), 'auto direction announced in group chat');

// 8c) A reworded duplicate direction is deduped by similarity.
let dupDir = applyEv(auto, {
  type: 'tool/call',
  seq: 3,
  time: 300,
  data: {
    callId: 'd-dup',
    name: 'research_direction',
    arguments: JSON.stringify({ action: 'propose', title: '稀疏注意力加检索混合架构', proposedBy: '另一位专家' }),
  },
});
assert.equal(dupDir.directions.length, 1, 'similar reworded direction is deduped');

// 8d) Live status is appended to the main researcher's system prompt.
handleState = miss;
const liveText = sectionDef.text({ agent: { session: { header: { origin: 'root' } } } });
assert.ok(liveText.includes('研究小组实时状态'), 'live status appended to guide');
assert.ok(liveText.includes('未召请专家评审'), 'live status reports missed reviews');
handleState = undefined;
const noStateText = sectionDef.text({ agent: { session: { header: { origin: 'root' } } } });
assert.ok(noStateText.includes('持续研究循环') && !noStateText.includes('研究小组实时状态'), 'no live status without state');

// 8e) research_goal next warns when the round has not been reviewed.
handleState = miss;
const nextWarn = await tools.research_goal.execute(
  { action: 'next', question: '验证 B 在边界条件下的表现' },
  { agent: rootAgent },
);
assert.ok(nextWarn.ok);
assert.ok(nextWarn.text.includes('专家评审'), 'next warns when no expert review happened');
handleState = undefined;

// 9) Manual-control HTTP route (/api/research-team).
assert.equal(webRoutes.length, 1, 'webServer route registered');
assert.equal(webRoutes[0].kind, 'prefix');
assert.equal(webRoutes[0].path, '/api/research-team');

const subAgent = { id: 'a2', session: { id: 's2', header: { origin: 'subagent' } } };
agentsStub.byId.set('s1', rootAgent);
agentsStub.byId.set('s2', subAgent);

function callRoute(method, url, body) {
  return new Promise((resolve) => {
    const listeners = {};
    const req = {
      method,
      url,
      on(event, cb) {
        (listeners[event] = listeners[event] || []).push(cb);
        return req;
      },
      destroy() {},
    };
    const res = {
      statusCode: 0,
      headers: {},
      writeHead(status, headers) {
        this.statusCode = status;
        Object.assign(this.headers, headers || {});
      },
      end(chunk) {
        const text = chunk ? String(chunk) : '';
        resolve({ status: this.statusCode, body: text ? JSON.parse(text) : null });
      },
    };
    webRoutes[0].handler(req, res);
    if (body !== undefined) {
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      for (const cb of listeners.data || []) cb(Buffer.from(text));
    }
    for (const cb of listeners.end || []) cb();
  });
}

await tools.research_goal.execute({ action: 'clear' }, { agent: rootAgent });
let routeRes = await callRoute('GET', '/api/research-team/status?sessionId=missing');
assert.equal(routeRes.status, 404, 'unknown session is 404');
routeRes = await callRoute('GET', '/api/research-team/status?sessionId=s2');
assert.equal(routeRes.status, 403, 'subagent session is 403');
routeRes = await callRoute('GET', '/api/research-team/status?sessionId=s1');
assert.equal(routeRes.status, 200);
assert.equal(routeRes.body.ok, true);
assert.equal(routeRes.body.status.running, false);
assert.equal(routeRes.body.status.objective, '');

routeRes = await callRoute('POST', '/api/research-team/start', { sessionId: 's1', goal: '  ' });
assert.equal(routeRes.status, 400, 'empty goal rejected');
assert.equal(routeRes.body.ok, false);

routeRes = await callRoute('POST', '/api/research-team/start', {
  sessionId: 's1',
  goal: '验证手动开启窗口',
  criteria: '能启动并能暂停',
});
assert.equal(routeRes.status, 200);
assert.equal(routeRes.body.ok, true, JSON.stringify(routeRes.body));
assert.equal(routeRes.body.status.running, true);
assert.equal(routeRes.body.status.goal, '验证手动开启窗口');
assert.equal(routeRes.body.status.criteria, '能启动并能暂停');
assert.ok(goalsStub.current.objective.includes('验证手动开启窗口'));
assert.equal(goalsStub.current.activation, 'armed');

routeRes = await callRoute('POST', '/api/research-team/pause', { sessionId: 's1' });
assert.equal(routeRes.status, 200);
assert.equal(routeRes.body.ok, true);
assert.equal(routeRes.body.status.running, false);
assert.equal(routeRes.body.status.phase, 'paused');

routeRes = await callRoute('POST', '/api/research-team/resume', { sessionId: 's1' });
assert.equal(routeRes.body.ok, true);
assert.equal(routeRes.body.status.running, true);
assert.equal(routeRes.body.status.phase, 'active');

routeRes = await callRoute('POST', '/api/research-team/clear', { sessionId: 's1' });
assert.equal(routeRes.body.ok, true);
assert.equal(routeRes.body.status.objective, '');
assert.equal(routeRes.body.status.running, false);
assert.equal(goalsStub.current, undefined);

routeRes = await callRoute('POST', '/api/research-team/unknown', { sessionId: 's1' });
assert.equal(routeRes.status, 404, 'unknown endpoint is 404');

console.log('ALL TESTS PASSED');
