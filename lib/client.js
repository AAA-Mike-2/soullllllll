/**
 * Client bundle for `dsh-research-team`.
 *
 * Renders the research group widget in `conversation.input.dock` (above the
 * composer card of the active conversation):
 *   1. a pinned 【预期目标】 bubble with status + success criteria;
 *   2. a WeChat-style group chat of user / researcher / expert messages.
 *
 * Tool calls are intentionally never rendered here — the dock only reads the
 * `researchTeam` session projection produced by the host half.
 */
window.__ModuleLoader__.load({
  id: 'dsh-research-team',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef } = React;

    const PROJECTION_KEY = 'researchTeam';
    const SECONDARY = 'var(--dsw-alias-label-secondary, #8a8a8a)';
    const PRIMARY = 'var(--dsw-alias-label-primary, #1f1f1f)';
    const BORDER = 'var(--dsw-alias-border-l1, #e3e3e3)';
    const PANEL_BG = 'var(--dsw-alias-bg-layer-1, #ffffff)';
    const CHAT_BG = 'var(--dsw-alias-bg-base, #f7f8fa)';
    const EXPERT_PALETTE = [
      '#e8a400',
      '#d9534f',
      '#8e6fd8',
      '#2f9e8f',
      '#3b82c4',
      '#c26a1b',
      '#b85c8a',
    ];

    /** Deterministic color so the same expert always gets the same avatar color. */
    function expertColor(name) {
      const text = String(name || '专家');
      let hash = 0;
      for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
      return EXPERT_PALETTE[hash % EXPERT_PALETTE.length];
    }

    function expertAvatar(name) {
      const text = String(name || '专').trim();
      return text ? Array.from(text)[0] : '专';
    }

    function formatTime(time) {
      if (typeof time !== 'number' || !Number.isFinite(time) || time <= 0) return '';
      const date = new Date(time);
      if (Number.isNaN(date.getTime())) return '';
      const hh = String(date.getHours()).padStart(2, '0');
      const mm = String(date.getMinutes()).padStart(2, '0');
      return hh + ':' + mm;
    }

    const EXPERT_MODE_LABELS = {
      review: '评审',
      propose: '前沿选题',
      survey: '前沿调研',
      redteam: '反方质疑',
    };

    function expertModeLabel(mode) {
      return EXPERT_MODE_LABELS[mode] || '评审';
    }

    function Avatar({ text, color, title }) {
      return h(
        'div',
        {
          title: title || text,
          style: {
            width: 26,
            height: 26,
            borderRadius: 13,
            background: color,
            color: '#ffffff',
            fontSize: 12,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            userSelect: 'none',
          },
        },
        text,
      );
    }

    function Bubble({ msg }) {
      if (msg.role === 'system') {
        return h(
          'div',
          { style: { textAlign: 'center', margin: '4px 0 10px' } },
          h(
            'span',
            {
              style: {
                display: 'inline-block',
                maxWidth: '92%',
                padding: '4px 10px',
                borderRadius: 10,
                fontSize: 11.5,
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                color: '#8a5a00',
                background: '#fff3d6',
                border: '1px solid #f0dda0',
              },
            },
            msg.text,
          ),
        );
      }
      const isUser = msg.role === 'user';
      const isExpert = msg.role === 'expert';
      const isConclusion = msg.kind === 'conclusion';
      const isNext = msg.kind === 'next';
      const isDirection = msg.kind === 'direction';
      const isProposal = msg.kind === 'proposal';
      const bubbleBg = isUser
        ? '#95ec69'
        : isDirection
          ? '#e6f7ee'
          : isExpert
            ? '#fff2cc'
            : isNext
              ? '#f1ecff'
              : '#eef3ff';
      const bubbleFg = isUser ? '#0f2408' : '#1f1f1f';
      const label = isUser
        ? '你'
        : isDirection
          ? (msg.name || '研究员') + ' · 新研究方向'
        : isExpert
          ? msg.name + '（专家' + (isProposal ? ' · 前沿选题' : '') + '）'
          : isConclusion
            ? '研究员 · 本轮结论'
            : isNext
              ? '研究员 · 下一轮问题'
              : msg.kind === 'progress'
                ? '研究员 · 进展'
                : '研究员';
      const avatarText = isUser ? '你' : isExpert ? expertAvatar(msg.name) : '研';
      const avatarBg = isUser ? '#3a7afe' : isExpert ? expertColor(msg.name) : '#4c6ef5';
      const time = formatTime(msg.time);
      return h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: isUser ? 'flex-end' : 'flex-start',
            marginBottom: 8,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: isUser ? 'row-reverse' : 'row',
              alignItems: 'flex-start',
              maxWidth: '84%',
              gap: 6,
            },
          },
          h(Avatar, { text: avatarText, color: avatarBg, title: label }),
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                alignItems: isUser ? 'flex-end' : 'flex-start',
                minWidth: 0,
              },
            },
            h(
              'div',
              {
                style: {
                  fontSize: 11,
                  color: SECONDARY,
                  marginBottom: 2,
                  whiteSpace: 'nowrap',
                },
              },
              label + (time ? '  ' + time : ''),
            ),
            h(
              'div',
              {
              style: {
                background: bubbleBg,
                  color: bubbleFg,
                  padding: '7px 10px',
                  borderRadius: 10,
                  fontSize: 13,
                  lineHeight: 1.5,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                border: isConclusion
                  ? '1px solid #b9c8ff'
                  : isNext
                    ? '1px dashed #a59cf0'
                    : isDirection
                      ? '1px solid #9fd8b8'
                    : '1px solid rgba(0, 0, 0, 0.06)',
                  boxShadow: isConclusion
                    ? 'inset 3px 0 0 #4c6ef5'
                    : isDirection
                      ? 'inset 3px 0 0 #2f9e6f'
                      : 'none',
                },
              },
              msg.text,
            ),
          ),
        ),
      );
    }

    function PendingRow({ item }) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            gap: 6,
            marginBottom: 8,
          },
        },
        h(Avatar, {
          text: expertAvatar(item.expert),
          color: expertColor(item.expert),
          title: item.expert,
        }),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
          h(
            'div',
            { style: { fontSize: 11, color: SECONDARY, marginBottom: 2 } },
            item.expert + '（专家 · ' + expertModeLabel(item.mode) + '）  ' + formatTime(item.time),
          ),
          h(
            'div',
            {
              style: {
                background: '#fff7e0',
                color: '#7a5b00',
                padding: '7px 10px',
                borderRadius: 10,
                fontSize: 13,
                border: '1px solid #f0dda0',
              },
            },
            '正在研判，请稍候…',
          ),
        ),
      );
    }

    function GoalCard({ goal, rounds }) {
      const status = goal.status || 'active';
      const done = status === 'done';
      const paused = status === 'paused';
      const blocked = status === 'blocked';
      const badge = done
        ? { text: '已完成', bg: '#c9f0cf', fg: '#1b6e2a' }
        : paused
          ? { text: '已暂停', bg: '#e5e5e5', fg: '#555555' }
          : blocked
            ? { text: '已阻塞', bg: '#ffd6d6', fg: '#8a1f1f' }
            : { text: '持续研究中', bg: '#ffe3a3', fg: '#7a4b00' };
      const icon = done ? '✅' : paused ? '⏸️' : blocked ? '⚠️' : '🎯';
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            padding: '9px 12px',
            background: done
              ? 'var(--dsw-alias-state-success-bg, #edf9ee)'
              : 'var(--dsw-alias-bg-base, #f7f7f8)',
            borderBottom: '1px solid ' + BORDER,
          },
        },
        h('span', { style: { fontSize: 15, lineHeight: '20px' } }, icon),
        h(
          'div',
          { style: { minWidth: 0, flex: 1 } },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                marginBottom: 2,
              },
            },
            h('span', { style: { fontSize: 12, fontWeight: 600, color: SECONDARY } }, '预期目标'),
            h(
              'span',
              {
                style: {
                  fontSize: 11,
                  padding: '1px 6px',
                  borderRadius: 8,
                  background: badge.bg,
                  color: badge.fg,
                },
              },
              badge.text + (status === 'active' && rounds > 0 ? ' · 第 ' + rounds + ' 轮' : ''),
            ),
          ),
          h(
            'div',
            {
              style: {
                fontSize: 13,
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              },
            },
            goal.text,
          ),
          goal.criteria
            ? h(
                'div',
                {
                  style: {
                    fontSize: 11.5,
                    color: SECONDARY,
                    marginTop: 3,
                    lineHeight: 1.45,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  },
                },
                '成功标准：' + goal.criteria,
              )
            : null,
          status === 'blocked' && goal.blockedReason
            ? h(
                'div',
                {
                  style: {
                    fontSize: 11.5,
                    color: '#8a1f1f',
                    marginTop: 3,
                    lineHeight: 1.45,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  },
                },
                '阻塞原因：' + goal.blockedReason,
              )
            : null,
        ),
      );
    }

    function ResearchTeamDock(props) {
      const useProjection = props ? props.useProjection : undefined;
      if (typeof useProjection !== 'function') return null;
      const projection = useProjection(PROJECTION_KEY);
      const [open, setOpen] = useState(true);
      const listRef = useRef(null);

      const goal = projection ? projection.goal : null;
      const rounds = projection && typeof projection.rounds === 'number' ? projection.rounds : 0;
      const messages = projection && Array.isArray(projection.messages) ? projection.messages : [];
      const pending = projection && Array.isArray(projection.pending) ? projection.pending : [];
      const frontier =
        projection && projection.frontier && Array.isArray(projection.frontier.trends)
          ? projection.frontier.trends
          : [];
      const openDirections =
        projection && Array.isArray(projection.directions)
          ? projection.directions.filter((row) => row && row.status === 'open')
          : [];
      const progress = projection && projection.progress ? projection.progress : null;
      const msgCount = messages.length;
      const pendingCount = pending.length;
      const latest = msgCount > 0 ? messages[msgCount - 1] : null;
      const latestPreview = latest
        ? (latest.role === 'expert'
            ? latest.name + '：'
            : latest.role === 'research'
              ? '研究员：'
              : '') + String(latest.text || '').replace(/\s+/g, ' ').trim()
        : '';

      useEffect(() => {
        if (open && listRef.current) {
          listRef.current.scrollTop = listRef.current.scrollHeight;
        }
      }, [open, msgCount, pendingCount]);

      if (!projection || (!goal && msgCount === 0 && pendingCount === 0)) return null;

      const toggle = () => setOpen((value) => !value);

      return h(
        'div',
        {
          style: {
            width: '100%',
            boxSizing: 'border-box',
            marginBottom: 8,
            border: '1px solid ' + BORDER,
            borderRadius: 14,
            background: PANEL_BG,
            boxShadow: '0 2px 10px rgba(0, 0, 0, 0.06)',
            overflow: 'hidden',
            color: PRIMARY,
            fontFamily: 'inherit',
          },
        },
        goal ? h(GoalCard, { goal, rounds }) : null,
        h(
          'div',
          {
            role: 'button',
            tabIndex: 0,
            'aria-expanded': open,
            onClick: toggle,
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                toggle();
              }
            },
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 12px',
              cursor: 'pointer',
              userSelect: 'none',
            },
          },
          h('span', { style: { fontSize: 14 } }, '💬'),
          h(
            'span',
            { style: { fontSize: 12.5, fontWeight: 600, flexShrink: 0 } },
            '研究小组',
          ),
          h(
            'span',
            { style: { fontSize: 11.5, color: SECONDARY, flexShrink: 0 } },
            msgCount +
              ' 条消息' +
              (pendingCount > 0 ? ' · ' + pendingCount + ' 位专家在评审' : '') +
              (frontier.length > 0 ? ' · 前沿 ' + frontier.length : '') +
              (openDirections.length > 0 ? ' · 新方向 ' + openDirections.length : '') +
              (goal && goal.status === 'active' ? ' · 自动续研中' : '') +
              (progress && progress.autoPaused
                ? ' · 已自动暂停'
                : progress && progress.streak > 0
                  ? ' · 无进展 ' + progress.streak + '/' + progress.limit
                  : '') +
              (progress && !progress.reviewed && progress.missedReviewStreak > 0
                ? ' · 缺评审 ' + progress.missedReviewStreak + ' 轮'
                : ''),
          ),
          !open && latestPreview
            ? h(
                'span',
                {
                  title: latestPreview,
                  style: {
                    fontSize: 11.5,
                    color: SECONDARY,
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    whiteSpace: 'nowrap',
                    textOverflow: 'ellipsis',
                  },
                },
                latestPreview,
              )
            : h('span', { style: { flex: 1 } }),
          h('span', { style: { fontSize: 11, color: SECONDARY } }, open ? '▾' : '▸'),
        ),
        open
          ? h(
              'div',
              {
                ref: listRef,
                style: {
                  maxHeight: 280,
                  overflowY: 'auto',
                  padding: '10px 10px 2px',
                  background: CHAT_BG,
                  borderTop: '1px solid ' + BORDER,
                },
              },
              messages.length === 0 && pending.length === 0
                ? h(
                    'div',
                    {
                      style: {
                        fontSize: 12,
                        color: SECONDARY,
                        textAlign: 'center',
                        padding: '8px 0',
                      },
                    },
                    '还没有群聊消息',
                  )
                : null,
              frontier.length > 0 || openDirections.length > 0
                ? h(
                    'div',
                    {
                      style: {
                        marginBottom: 8,
                        padding: '6px 8px',
                        borderRadius: 10,
                        background: '#ffffff',
                        border: '1px solid ' + BORDER,
                        fontSize: 11.5,
                        color: SECONDARY,
                        lineHeight: 1.5,
                      },
                    },
                    frontier.length > 0
                      ? h(
                          'div',
                          null,
                          '前沿雷达：' +
                            frontier
                              .slice(-3)
                              .map((row) => row.title)
                              .join('；') +
                            (projection.frontier && projection.frontier.updatedAt
                              ? '（更新于 ' +
                                new Date(projection.frontier.updatedAt).toLocaleDateString() +
                                '）'
                              : ''),
                        )
                      : null,
                    openDirections.length > 0
                      ? h(
                          'div',
                          null,
                          '待决策方向：' +
                            openDirections
                              .slice(-3)
                              .map(
                                (row) =>
                                  row.title +
                                  (row.feasibility !== undefined || row.novelty !== undefined
                                    ? '（可行性 ' +
                                      (row.feasibility !== undefined ? row.feasibility : '-') +
                                      ' / 新颖性 ' +
                                      (row.novelty !== undefined ? row.novelty : '-') +
                                      '）'
                                    : ''),
                              )
                              .join('；'),
                        )
                      : null,
                  )
                : null,
              messages.map((msg) => h(Bubble, { key: msg.id, msg })),
              pending.map((item) => h(PendingRow, { key: item.callId, item })),
            )
          : null,
      );
    }

    const inject = ['slots'];

    function apply(ctx) {
      ctx.slots.inject('conversation.input.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.dock',
            id: 'research-team',
            order: 12,
            label: '研究小组',
          },
          ResearchTeamDock,
        ),
      );
    }

    return { inject, apply };
  },
});
