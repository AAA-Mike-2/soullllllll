/**
 * Unit tests for dsh-research-team host half (fold + tools).
 * Run: node test.mjs
 */
import assert from 'node:assert';

const mod = await import('./lib/index.js');
console.log('exports:', Object.keys(mod));

let projectionDef;
let sectionDef;
const tools = {};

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
    return name === 'subagents' ? subagentsStub : undefined;
  },
  effect() { return () => {}; },
};

let subagentsStub;
mod.apply(ctx);

assert.ok(projectionDef, 'projection registered');
assert.ok(sectionDef, 'systemPrompt section registered');
assert.deepEqual(Object.keys(tools).sort(), ['expert_review', 'research_goal']);

// 1) Fold events.
let state = projectionDef.init({}, 0);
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
const view = projectionDef.wire.view(state);
projectionDef.wire.viewSchema.parse(view);

assert.deepEqual(state.goal && state.goal.status, 'done');
assert.equal(view.messages.length, 4, 'user + expert + assistant + conclusion');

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
assert.equal(state.messages.length, 6, 'continuation still lands in the group chat');
assert.equal(view.pending.length, 0);
// Tool calls (research_goal / expert_review) must never leak into the group chat.
assert.ok(view.messages.every((m) => m.kind !== 'tool-call'), 'no tool-call rows in chat');
assert.equal(view.messages[0].text, '研究一下 A 与 B 的对比');
assert.equal(view.messages[2].text, '阶段进展：已完成基线梳理。');

// 1b) Replaying the same durable events must be idempotent.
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
assert.strictEqual(projectionDef.wire.view(state).messages.length, 6, 'replayed goal call adds no row');
state = fold({
  type: 'tool/call',
  seq: 5,
  time: 1400,
  data: { callId: 'call-2', name: 'expert_review', arguments: JSON.stringify({ expert: '方法学专家', question: '这个对比设计合理吗？' }) },
});
assert.equal(Object.keys(state.pending).length, 0, 'replayed expert call after its result stays settled');

// 1c) A turn that ends while an expert call is pending must clear pending.
state = fold({
  type: 'tool/call',
  seq: 9,
  time: 1800,
  data: { callId: 'call-9', name: 'expert_review', arguments: JSON.stringify({ expert: '方法学专家', question: '中断测试' }) },
});
assert.equal(Object.keys(state.pending).length, 1);
const interrupted = fold({ type: 'turn/end', seq: 10, time: 1900, data: { reason: { kind: 'aborted' } } });
assert.equal(Object.keys(interrupted.pending).length, 0, 'turn/end clears pending');
assert.equal(projectionDef.wire.view(interrupted).messages.length, 7, 'interrupted note added');
assert.equal(projectionDef.wire.view(interrupted).messages[6].kind, 'interrupted');
state = interrupted;

// 2) research_goal tool.
const goalOut = await tools.research_goal.execute({ action: 'set', goal: 'G', criteria: 'C' }, { agent: { session: { header: { origin: 'root' } } } });
assert.equal(goalOut.ok, true);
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
console.log(JSON.stringify(view, null, 2));
