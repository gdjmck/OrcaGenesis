import React from 'react';

export interface ChartCandidate {
  genome_id: string;
  genome_name: string;
  genome_version: number;
  topology: string;
  avg_quality: number;
  avg_reliability: number;
  avg_speed_ms: number;
  avg_speed_score: number;
  avg_tool_efficiency: number;
  avg_maintainability: number;
  hard_gate_pass_rate: number;
  pareto_rank: number;
  stats?: {
    pass_at_1: number;
    quality_ci95_low: number;
    quality_ci95_high: number;
  };
}

const SERIES_COLORS = ['#38bdf8', '#34d399', '#a78bfa', '#fbbf24'];

/**
 * Interactive SVG Scatter Plot: Speed (ms, lower is better -> left) vs Quality (0..1, higher is better -> top),
 * highlighting the Rank 1 Pareto Frontier polyline.
 */
export function ParetoScatterChart({ candidates }: { candidates: ChartCandidate[] }) {
  if (!candidates.length) return null;

  const width = 500;
  const height = 260;
  const pad = { top: 24, right: 32, bottom: 38, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const speeds = candidates.map((c) => c.avg_speed_ms);
  const minSpeed = Math.max(0, Math.min(...speeds) * 0.85);
  const maxSpeed = Math.max(minSpeed + 100, Math.max(...speeds) * 1.12);

  const xScale = (ms: number) =>
    pad.left + ((ms - minSpeed) / Math.max(1, maxSpeed - minSpeed)) * plotW;
  const yScale = (q: number) => pad.top + (1 - Math.max(0, Math.min(1, q))) * plotH;

  const front = candidates
    .filter((c) => c.pareto_rank === 1)
    .sort((a, b) => a.avg_speed_ms - b.avg_speed_ms);

  const frontPoints = front.map((c) => `${xScale(c.avg_speed_ms)},${yScale(c.avg_quality)}`).join(' ');

  return (
    <div className="chart-box">
      <div className="chart-title">Pareto Tradeoff: Execution Speed (ms) vs. Quality</div>
      <svg viewBox={`0 0 ${width} ${height}`} className="svg-chart">
        {/* Grid lines */}
        {[0, 0.25, 0.5, 0.75, 1].map((q) => {
          const y = yScale(q);
          return (
            <g key={q}>
              <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="#263248" strokeDasharray="3 3" />
              <text x={pad.left - 8} y={y + 4} textAnchor="end" fill="#8ea0bc" fontSize="10">
                {q.toFixed(2)}
              </text>
            </g>
          );
        })}

        {/* Axes */}
        <line x1={pad.left} y1={pad.top} x2={pad.left} y2={height - pad.bottom} stroke="#3b4c6b" />
        <line
          x1={pad.left}
          y1={height - pad.bottom}
          x2={width - pad.right}
          y2={height - pad.bottom}
          stroke="#3b4c6b"
        />
        <text x={width / 2} y={height - 8} textAnchor="middle" fill="#8ea0bc" fontSize="11">
          Avg Latency (ms — lower/left is faster)
        </text>

        {/* Pareto Front polyline */}
        {front.length > 1 && (
          <polyline
            fill="none"
            stroke="#34d399"
            strokeWidth="2"
            strokeDasharray="5 3"
            points={frontPoints}
          />
        )}

        {/* Candidate nodes */}
        {candidates.map((c) => {
          const cx = xScale(c.avg_speed_ms);
          const cy = yScale(c.avg_quality);
          const isFront = c.pareto_rank === 1;
          const color = c.hard_gate_pass_rate === 0 ? '#f87171' : isFront ? '#34d399' : '#8ea0bc';
          return (
            <g key={c.genome_id}>
              <title>
                {`${c.genome_name}@v${c.genome_version} (${c.topology})\nQuality: ${c.avg_quality.toFixed(3)} | Speed: ${c.avg_speed_ms}ms\nHard Gate: ${(c.hard_gate_pass_rate * 100).toFixed(0)}% | Rank ${c.pareto_rank}`}
              </title>
              <circle
                cx={cx}
                cy={cy}
                r={isFront ? 6.5 : 5}
                fill={color}
                stroke="#0b0f17"
                strokeWidth="1.5"
              />
              <text x={cx + 8} y={cy - 6} fill="#e6edf7" fontSize="10.5">
                {c.genome_name}@v{c.genome_version}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * 5-Objective Radar Polygon comparing top candidates across Quality, Reliability, Speed, Tool Eff., Maintainability.
 */
export function MultiObjectiveRadarChart({ candidates }: { candidates: ChartCandidate[] }) {
  const top = candidates.slice(0, 3);
  if (!top.length) return null;

  const size = 260;
  const cx = size / 2 + 30;
  const cy = size / 2;
  const radius = 84;
  const axes = [
    { label: 'Quality', get: (c: ChartCandidate) => c.avg_quality },
    { label: 'Reliability', get: (c: ChartCandidate) => c.avg_reliability },
    { label: 'Speed', get: (c: ChartCandidate) => c.avg_speed_score },
    { label: 'Tool Eff.', get: (c: ChartCandidate) => c.avg_tool_efficiency },
    { label: 'Maintain.', get: (c: ChartCandidate) => c.avg_maintainability },
  ];

  const pointAt = (idx: number, val: number) => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / axes.length;
    const r = Math.max(0.05, Math.min(1, val)) * radius;
    return {
      x: cx + r * Math.cos(angle),
      y: cy + r * Math.sin(angle),
    };
  };

  return (
    <div className="chart-box">
      <div className="chart-title">5-Objective Pareto Radar (Top 3 Candidates)</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <svg viewBox={`0 0 ${size + 60} ${size}`} className="svg-chart" style={{ maxWidth: 310 }}>
          {[0.33, 0.66, 1].map((ring) => {
            const pts = axes
              .map((_, idx) => {
                const p = pointAt(idx, ring);
                return `${p.x},${p.y}`;
              })
              .join(' ');
            return <polygon key={ring} points={pts} fill="none" stroke="#263248" />;
          })}

          {axes.map((ax, idx) => {
            const end = pointAt(idx, 1);
            const lbl = pointAt(idx, 1.22);
            return (
              <g key={ax.label}>
                <line x1={cx} y1={cy} x2={end.x} y2={end.y} stroke="#263248" />
                <text x={lbl.x} y={lbl.y + 3} textAnchor="middle" fill="#8ea0bc" fontSize="10">
                  {ax.label}
                </text>
              </g>
            );
          })}

          {top.map((c, sIdx) => {
            const color = SERIES_COLORS[sIdx % SERIES_COLORS.length]!;
            const pts = axes
              .map((ax, idx) => {
                const p = pointAt(idx, ax.get(c));
                return `${p.x},${p.y}`;
              })
              .join(' ');
            return (
              <polygon
                key={c.genome_id}
                points={pts}
                fill={color}
                fillOpacity="0.16"
                stroke={color}
                strokeWidth="2"
              />
            );
          })}
        </svg>

        <div style={{ fontSize: 12 }}>
          {top.map((c, idx) => (
            <div key={c.genome_id} style={{ marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  display: 'inline-block',
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: SERIES_COLORS[idx % SERIES_COLORS.length],
                }}
              />
              <span>
                <strong>{c.genome_name}</strong> <span className="muted">v{c.genome_version}</span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Syntax-highlighted Unified Git Diff viewer.
 */
export function UnifiedDiffViewer({ content }: { content: string }) {
  const lines = content.split('\n');
  return (
    <div className="diff-block">
      {lines.map((line, i) => {
        let cls = 'diff-line';
        if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
          cls += ' diff-hdr';
        } else if (line.startsWith('@@')) {
          cls += ' diff-hunk';
        } else if (line.startsWith('+')) {
          cls += ' diff-add';
        } else if (line.startsWith('-')) {
          cls += ' diff-del';
        }
        return (
          <div key={i} className={cls}>
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}
