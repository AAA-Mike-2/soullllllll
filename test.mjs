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

console.log('ALL TESTS PASSED');
