import React, { useEffect, useState, useCallback } from 'react';
import {
  Activity,
  Beaker,
  CheckSquare,
  Dna,
  GitBranch,
  BarChart3,
  Settings,
  Terminal,
  RefreshCw,
  Play,
  Download,
  ShieldCheck,
  XCircle,
  Sparkles,
  GitMerge,
  Trash2,
} from 'lucide-react';
import { apiFetch, apiFetchText } from './api';
import {
  MultiObjectiveRadarChart,
  ParetoScatterChart,
  UnifiedDiffViewer,
} from './components/VisualCharts';

type Page =
  | 'overview'
  | 'tasks'
  | 'run_detail'
  | 'genomes'
  | 'experiments'
  | 'evolution'
  | 'benchmark'
  | 'settings';

function statusBadge(status: string) {
  const s = status.toUpperCase();
  if (['SUCCEEDED', 'PASSED', 'COMPLETED', 'APPROVED', 'PROMOTED', 'ACTIVE', 'OK'].includes(s)) {
    return <span className="badge ok">{status}</span>;
  }
  if (['RUNNING', 'STARTING', 'EVALUATING', 'QUEUED', 'PENDING_APPROVAL', 'CANDIDATE'].includes(s)) {
    return <span className="badge accent">{status}</span>;
  }
  if (['REJECTED', 'FAILED', 'FAILED_HARD_GATE', 'INTERRUPTED', 'CANCELLED'].includes(s)) {
    return <span className="badge err">{status}</span>;
  }
  return <span className="badge">{status}</span>;
}

export default function App() {
  const [page, setPage] = useState<Page>('overview');
  const [health, setHealth] = useState<any>(null);
  const [genomes, setGenomes] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [experiments, setExperiments] = useState<any[]>([]);
  const [promotions, setPromotions] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>(null);
  const [benchmarkSuite, setBenchmarkSuite] = useState<any[]>([]);

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<any>(null);
  const [runEvents, setRunEvents] = useState<any[]>([]);
  const [artifactView, setArtifactView] = useState<{ kind: string; name: string; content: string } | null>(null);
  const [showTrace, setShowTrace] = useState(false);
  const [compareRunId, setCompareRunId] = useState<string>('');
  const [compareRunDetail, setCompareRunDetail] = useState<any>(null);
  const [compareRunDiff, setCompareRunDiff] = useState<string>('');

  const [selectedExpId, setSelectedExpId] = useState<string | null>(null);
  const [expSummary, setExpSummary] = useState<any>(null);
  const [exportPreview, setExportPreview] = useState<string | null>(null);

  const [selectedGenomeId, setSelectedGenomeId] = useState<string | null>(null);
  const [compareGenomeId, setCompareGenomeId] = useState<string>('');
  const [genomeDiffs, setGenomeDiffs] = useState<any[] | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Task Form
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [taskRepo, setTaskRepo] = useState('');
  const [taskTestCmd, setTaskTestCmd] = useState('node --test test/public.test.js');
  const [taskHiddenCmd, setTaskHiddenCmd] = useState('node --test test/hidden.test.js');

  // Experiment Form
  const [expName, setExpName] = useState('');
  const [expHypothesis, setExpHypothesis] = useState('');
  const [expReplicates, setExpReplicates] = useState(2);
  const [expSelectedTasks, setExpSelectedTasks] = useState<string[]>([]);
  const [expValidationTasks, setExpValidationTasks] = useState<string[]>([]);
  const [expSelectedGenomes, setExpSelectedGenomes] = useState<string[]>([]);

  // Commit Harvester Form
  const [harvestRepo, setHarvestRepo] = useState('');
  const [harvestRef, setHarvestRef] = useState('HEAD');
  const [harvestTestCmd, setHarvestTestCmd] = useState('');

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4500);
  };

  const refreshAll = useCallback(async () => {
    try {
      const [h, g, t, r, e, p, s, b] = await Promise.all([
        apiFetch<any>('/api/health'),
        apiFetch<any>('/api/v1/genomes'),
        apiFetch<any>('/api/v1/tasks'),
        apiFetch<any>('/api/v1/runs'),
        apiFetch<any>('/api/v1/experiments'),
        apiFetch<any>('/api/v1/promotions'),
        apiFetch<any>('/api/v1/settings'),
        apiFetch<any>('/api/v1/benchmarks/suite').catch(() => ({ items: [] })),
      ]);
      setHealth(h);
      setGenomes(g.items ?? []);
      setTasks(t.items ?? []);
      setRuns(r.items ?? []);
      setExperiments(e.items ?? []);
      setPromotions(p.items ?? []);
      setSettings(s);
      setBenchmarkSuite(b.items ?? []);
    } catch (err) {
      notify(`API error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}/ws?channel=all`);
    ws.onmessage = (ev) => {
      try {
        const evt = JSON.parse(ev.data);
        if (evt.run_id && evt.run_id === selectedRunId) {
          setRunEvents((prev) => [...prev, evt]);
        }
        if (['run.completed', 'run.failed', 'run.cancelled', 'evaluation.completed'].includes(evt.type)) {
          void refreshAll();
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  }, [selectedRunId, refreshAll]);

  const openRunDetail = async (runId: string) => {
    setSelectedRunId(runId);
    setArtifactView(null);
    setCompareRunId('');
    setCompareRunDetail(null);
    setCompareRunDiff('');
    setShowTrace(false);
    setPage('run_detail');
    const [detail, evts] = await Promise.all([
      apiFetch<any>(`/api/v1/runs/${runId}`),
      apiFetch<any>(`/api/v1/runs/${runId}/events`),
    ]);
    setRunDetail(detail);
    setRunEvents(evts.items ?? []);

    // Automatically open git_diff artifact if present
    const diffArt = (detail.artifacts ?? []).find((a: any) => a.kind === 'git_diff');
    if (diffArt) {
      const res = await apiFetch<any>(`/api/v1/runs/${runId}/artifacts/${diffArt.id}/content`);
      setArtifactView({
        kind: 'git_diff',
        name: diffArt.metadata_json?.filename ?? 'changes.diff',
        content: res.content,
      });
    }
  };

  const handleCompareRun = async (otherId: string) => {
    setCompareRunId(otherId);
    if (!otherId) {
      setCompareRunDetail(null);
      setCompareRunDiff('');
      return;
    }
    const detail = await apiFetch<any>(`/api/v1/runs/${otherId}`);
    setCompareRunDetail(detail);
    const diffArt = (detail.artifacts ?? []).find((a: any) => a.kind === 'git_diff');
    if (diffArt) {
      const res = await apiFetch<any>(`/api/v1/runs/${otherId}/artifacts/${diffArt.id}/content`);
      setCompareRunDiff(res.content);
    } else {
      setCompareRunDiff('# No diff artifact');
    }
  };

  const openExperimentDetail = async (expId: string, targetPage: Page = 'experiments') => {
    setSelectedExpId(expId);
    setExportPreview(null);
    setPage(targetPage);
    const sum = await apiFetch<any>(`/api/v1/experiments/${expId}`);
    setExpSummary(sum);
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/tasks', {
        method: 'POST',
        body: JSON.stringify({
          title: taskTitle,
          description: taskDesc,
          repo_path: taskRepo,
          acceptance: {
            test_command: taskTestCmd || undefined,
            hidden_test_command: taskHiddenCmd || undefined,
            required_checks: ['unit_tests'],
          },
        }),
      });
      setTaskTitle('');
      setTaskDesc('');
      notify('Task created');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExecuteTask = async (taskId: string) => {
    const gIds = genomes.slice(0, 2).map((g) => g.id);
    try {
      await apiFetch(`/api/v1/tasks/${taskId}/execute`, {
        method: 'POST',
        body: JSON.stringify({ genome_ids: gIds }),
      });
      notify(`Queued ${gIds.length} isolated holdout-guarded run(s)`);
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApplyPatch = async (runId: string) => {
    try {
      const res = await apiFetch<any>(`/api/v1/runs/${runId}/apply-patch`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      notify(`Applied winning patch to branch "${res.branch_name}" (${res.commit_hash.slice(0, 7)})`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleMutateGenome = async (genomeId: string, operator: string) => {
    try {
      const child = await apiFetch<any>(`/api/v1/genomes/${genomeId}/mutate`, {
        method: 'POST',
        body: JSON.stringify({ operator }),
      });
      notify(`Created ${operator} genome ${child.name}@v${child.version}`);
      setSelectedGenomeId(child.id);
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDiffGenomes = async (aId: string, bId: string) => {
    setCompareGenomeId(bId);
    if (!aId || !bId) {
      setGenomeDiffs(null);
      return;
    }
    try {
      const res = await apiFetch<any>(`/api/v1/genomes/${aId}/diff/${bId}`);
      setGenomeDiffs(res.diffs ?? []);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCrossoverGenomes = async (aId: string, bId: string) => {
    if (!aId || !bId || aId === bId) {
      notify('Select two distinct Genomes for crossover');
      return;
    }
    try {
      const child = await apiFetch<any>('/api/v1/genomes/crossover', {
        method: 'POST',
        body: JSON.stringify({ parent_a_id: aId, parent_b_id: bId }),
      });
      notify(`Crossover created ${child.name}@v${child.version}`);
      setSelectedGenomeId(child.id);
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateExperiment = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const trainIds = expSelectedTasks.length ? expSelectedTasks : tasks.slice(0, 1).map((t) => t.id);
      const valIds = expValidationTasks.filter((id) => !trainIds.includes(id));
      const created = await apiFetch<any>('/api/v1/experiments', {
        method: 'POST',
        body: JSON.stringify({
          name: expName,
          hypothesis: expHypothesis,
          task_ids: trainIds,
          validation_task_ids: valIds,
          genome_ids: expSelectedGenomes.length ? expSelectedGenomes : genomes.slice(0, 2).map((g) => g.id),
          replicates: expReplicates,
        }),
      });
      setExpName('');
      setExpHypothesis('');
      notify(`Experiment "${created.name}" created`);
      await refreshAll();
      await openExperimentDetail(created.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartExperiment = async (expId: string) => {
    try {
      await apiFetch(`/api/v1/experiments/${expId}/start`, {
        method: 'POST',
        body: JSON.stringify({ await: false }),
      });
      notify('Experiment started in isolated holdout-guarded worktrees');
      await refreshAll();
      await openExperimentDetail(expId);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleEvolveExperiment = async (expId: string) => {
    try {
      const res = await apiFetch<any>(`/api/v1/experiments/${expId}/evolve`, {
        method: 'POST',
        body: JSON.stringify({ elite_count: 2 }),
      });
      notify(`Generation ${res.generation.index} evolved with ${res.offspring.length} reflective candidate(s)`);
      await refreshAll();
      await openExperimentDetail(expId, 'evolution');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAutoEvolveExperiment = async (expId: string) => {
    try {
      notify('Running 2-generation closed-loop Auto-Evolution...');
      const res = await apiFetch<any>(`/api/v1/experiments/${expId}/auto-evolve`, {
        method: 'POST',
        body: JSON.stringify({ generations: 2, elite_count: 2 }),
      });
      notify(`Auto-Evolve finished (${res.generations_executed} gen): ${res.stop_reason}`);
      await refreshAll();
      await openExperimentDetail(expId, 'evolution');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRequestPromotion = async (genomeId: string, expId: string, baselineId?: string) => {
    try {
      const promo = await apiFetch<any>('/api/v1/promotions', {
        method: 'POST',
        body: JSON.stringify({
          genome_id: genomeId,
          experiment_id: expId,
          baseline_genome_id: baselineId,
          required_replicates: 1,
        }),
      });
      notify(promo.gate_result.eligible ? 'Promotion requested (awaiting human approval)' : 'Promotion gate failed — inspect reasons');
      await refreshAll();
      setPage('evolution');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApprovePromotion = async (promoId: string) => {
    if (!window.confirm('Confirm human approval to promote this Genome candidate?')) return;
    try {
      await apiFetch(`/api/v1/promotions/${promoId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ approved_by: 'local-researcher', notes: 'Approved via Dashboard' }),
      });
      notify('Promotion approved');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRejectPromotion = async (promoId: string) => {
    try {
      await apiFetch(`/api/v1/promotions/${promoId}/reject`, {
        method: 'POST',
        body: JSON.stringify({ decided_by: 'local-researcher', notes: 'Rejected via Dashboard' }),
      });
      notify('Promotion rejected');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSeedBenchmarkSuite = async () => {
    try {
      const res = await apiFetch<any>('/api/v1/benchmarks/seed-suite', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      notify(`Seeded ${res.seeded_count} new benchmark task(s) (${res.total_suite_tasks} total in suite)`);
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleHarvestCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<any>('/api/v1/benchmarks/harvest-commit', {
        method: 'POST',
        body: JSON.stringify({
          repo_path: harvestRepo,
          commit_ref: harvestRef || 'HEAD',
          test_command: harvestTestCmd || undefined,
        }),
      });
      notify(`Harvested task "${res.task.title}" pinned to parent ${res.task.base_ref.slice(0, 7)}`);
      setHarvestRepo('');
      await refreshAll();
      setPage('tasks');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExport = async (expId: string, format: 'json' | 'csv' | 'markdown') => {
    const text = await apiFetchText(`/api/v1/experiments/${expId}/export?format=${format}`);
    setExportPreview(text);
  };

  const selectedGenome = genomes.find((g) => g.id === selectedGenomeId) ?? null;

  const navItems: Array<{ id: Page; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview', icon: <Activity size={16} /> },
    { id: 'tasks', label: 'Tasks', icon: <CheckSquare size={16} /> },
    { id: 'run_detail', label: 'Run Detail', icon: <Terminal size={16} /> },
    { id: 'genomes', label: 'Genome Lab', icon: <Dna size={16} /> },
    { id: 'experiments', label: 'Experiments', icon: <Beaker size={16} /> },
    { id: 'evolution', label: 'Evolution View', icon: <GitBranch size={16} /> },
    { id: 'benchmark', label: 'Benchmark Hub', icon: <BarChart3 size={16} /> },
    { id: 'settings', label: 'Settings', icon: <Settings size={16} /> },
  ];

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <h1>ORCA GENESIS</h1>
          <span>v0.2 · Self-Evolving Lab</span>
        </div>
        {navItems.map((item) => (
          <button
            key={item.id}
            className={`nav-btn ${page === item.id ? 'active' : ''}`}
            onClick={() => setPage(item.id)}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </aside>

      <main className="main">
        <div className="header">
          <h2>{navItems.find((n) => n.id === page)?.label}</h2>
          <div className="row-actions">
            {toast && <span className="badge accent">{toast}</span>}
            <button className="btn" onClick={() => void refreshAll()}>
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
        </div>

        {/* OVERVIEW */}
        {page === 'overview' && (
          <>
            <div className="grid-4">
              <div className="card">
                <div className="stat-label">System Health</div>
                <div className="stat-value">{health ? health.status.toUpperCase() : '—'}</div>
                <div className="muted mono">v{health?.version ?? '0.2.0'}</div>
              </div>
              <div className="card">
                <div className="stat-label">Active / Queued Runs</div>
                <div className="stat-value">
                  {health?.queue?.activeCount ?? 0} / {health?.queue?.queuedCount ?? 0}
                </div>
                <div className="muted">Max concurrency: {health?.queue?.maxConcurrentRuns ?? 2}</div>
              </div>
              <div className="card">
                <div className="stat-label">Genomes Registered</div>
                <div className="stat-value">{genomes.length}</div>
                <div className="muted">Immutable SHA-256 lineage</div>
              </div>
              <div className="card">
                <div className="stat-label">Experiments / Tasks</div>
                <div className="stat-value">
                  {experiments.length} / {tasks.length}
                </div>
                <div className="muted">{runs.length} total run(s)</div>
              </div>
            </div>

            <div className="card">
              <h3>Recent Runs</h3>
              <table>
                <thead>
                  <tr>
                    <th>Run ID</th>
                    <th>Status</th>
                    <th>Genome</th>
                    <th>Replicate</th>
                    <th>Budget / Tools</th>
                    <th>Provider Usage</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.slice(0, 12).map((r) => (
                    <tr key={r.id}>
                      <td className="mono">{r.id}</td>
                      <td>{statusBadge(r.status)}</td>
                      <td className="mono">{r.genome_id}</td>
                      <td>#{r.replicate}</td>
                      <td className="mono">
                        {r.platform_budget_used}u / {r.tool_calls_count} calls
                      </td>
                      <td className="mono muted">
                        {r.usage?.source === 'provider_reported' ? r.usage.total_tokens : 'unknown'}
                      </td>
                      <td>
                        <button className="btn" onClick={() => void openRunDetail(r.id)}>
                          Inspect
                        </button>
                      </td>
                    </tr>
                  ))}
                  {runs.length === 0 && (
                    <tr>
                      <td colSpan={7} className="muted">
                        No runs yet. Seed the Benchmark Suite in Benchmark Hub or create a Task.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* TASKS */}
        {page === 'tasks' && (
          <div className="grid-2">
            <div className="card">
              <h3>Create Engineering Task</h3>
              <form onSubmit={handleCreateTask}>
                <div className="form-row">
                  <label>Title *</label>
                  <input
                    value={taskTitle}
                    onChange={(e) => setTaskTitle(e.target.value)}
                    required
                    placeholder="Fix discount calculation bug"
                  />
                </div>
                <div className="form-row">
                  <label>Description *</label>
                  <textarea
                    rows={3}
                    value={taskDesc}
                    onChange={(e) => setTaskDesc(e.target.value)}
                    required
                    placeholder="Describe expected behavior and constraints"
                  />
                </div>
                <div className="form-row">
                  <label>Git Repository Path *</label>
                  <input
                    value={taskRepo}
                    onChange={(e) => setTaskRepo(e.target.value)}
                    required
                    placeholder="/absolute/path/to/git/repo"
                  />
                </div>
                <div className="form-row">
                  <label>Deterministic Test Command (Immutable Guarded) *</label>
                  <input value={taskTestCmd} onChange={(e) => setTaskTestCmd(e.target.value)} />
                </div>
                <div className="form-row">
                  <label>Holdout Validation Test Command (Physically Isolated During Run)</label>
                  <input value={taskHiddenCmd} onChange={(e) => setTaskHiddenCmd(e.target.value)} />
                </div>
                <button className="btn primary" type="submit">
                  Create Task
                </button>
              </form>
            </div>

            <div className="card">
              <h3>Tasks ({tasks.length})</h3>
              <table>
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Category</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <strong>{t.title}</strong>
                        <div className="muted mono">{t.repo_path}</div>
                      </td>
                      <td>
                        <span className="badge">{t.category}</span>
                      </td>
                      <td>{statusBadge(t.status)}</td>
                      <td>
                        <button className="btn primary" onClick={() => void handleExecuteTask(t.id)}>
                          <Play size={13} /> Run (2 Genomes)
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* RUN DETAIL */}
        {page === 'run_detail' && (
          <>
            {!runDetail ? (
              <div className="card muted">
                Select a Run from Overview or Experiments to inspect verdict, DAG handoffs, syntax diff, and trace.
              </div>
            ) : (
              <>
                <div className="card">
                  <div className="header" style={{ marginBottom: 12 }}>
                    <div>
                      <h3 style={{ margin: 0 }}>
                        Run <span className="mono">{runDetail.id}</span>
                      </h3>
                      <div className="muted mono">
                        Worktree: {runDetail.worktree_path ?? '—'} · Branch: {runDetail.branch_name ?? '—'}
                      </div>
                    </div>
                    <div className="row-actions">
                      {statusBadge(runDetail.status)}
                      <a
                        className="btn"
                        href={`/api/v1/runs/${runDetail.id}/patch`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Download size={13} /> .patch
                      </a>
                      {runDetail.status === 'SUCCEEDED' && (
                        <button className="btn primary" onClick={() => void handleApplyPatch(runDetail.id)}>
                          <GitMerge size={13} /> Apply Winner to Repo Branch
                        </button>
                      )}
                      {['QUEUED', 'STARTING', 'RUNNING'].includes(runDetail.status) && (
                        <button
                          className="btn danger"
                          onClick={async () => {
                            await apiFetch(`/api/v1/runs/${runDetail.id}/cancel`, { method: 'POST' });
                            await openRunDetail(runDetail.id);
                          }}
                        >
                          Cancel Run
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid-4">
                    <div>
                      <div className="stat-label">Hard Gate Verdict</div>
                      <div style={{ marginTop: 4 }}>
                        {runDetail.evaluation ? (
                          statusBadge(runDetail.evaluation.verdict)
                        ) : (
                          <span className="muted">Pending</span>
                        )}
                      </div>
                      <div className="muted mono">
                        Evaluator: {runDetail.evaluation?.evaluator_version ?? '—'}
                      </div>
                    </div>
                    <div>
                      <div className="stat-label">Quality / Maintainability</div>
                      <div className="stat-value" style={{ fontSize: 18 }}>
                        {runDetail.evaluation
                          ? `${runDetail.evaluation.metrics.quality} / ${runDetail.evaluation.metrics.maintainability}`
                          : '—'}
                      </div>
                      <div className="muted">Deterministic + Blind Judge</div>
                    </div>
                    <div>
                      <div className="stat-label">Platform Budget / Tool Calls</div>
                      <div className="stat-value" style={{ fontSize: 18 }}>
                        {runDetail.platform_budget_used}u / {runDetail.tool_calls_count}
                      </div>
                      <div className="muted">Provider usage: {runDetail.usage?.source ?? 'unknown'}</div>
                    </div>
                    <div>
                      <div className="stat-label">Checks Passed</div>
                      <div className="stat-value" style={{ fontSize: 18 }}>
                        {runDetail.evaluation
                          ? `${runDetail.evaluation.metrics.tests_passed}/${runDetail.evaluation.metrics.tests_total}`
                          : '—'}
                      </div>
                      <div className="muted">
                        Holdout: {runDetail.evaluation?.metrics.hidden_tests_passed ?? '—'}/
                        {runDetail.evaluation?.metrics.hidden_tests_total ?? '—'}
                      </div>
                    </div>
                  </div>
                  {runDetail.error_message && <div className="badge err">{runDetail.error_message}</div>}
                </div>

                {/* Multi-Agent DAG Handoffs & Review Feedback Loop */}
                {(runDetail.messages ?? []).length > 0 && (
                  <div className="card">
                    <h3>Multi-Agent DAG Handoffs & Review Loop ({runDetail.messages.length})</h3>
                    <table>
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Sender → Recipient</th>
                          <th>Summary / Feedback</th>
                        </tr>
                      </thead>
                      <tbody>
                        {runDetail.messages.map((m: any) => (
                          <tr key={m.id}>
                            <td>
                              <span
                                className={`badge ${m.message_type === 'review_feedback' ? 'accent' : ''}`}
                              >
                                {m.message_type}
                              </span>
                            </td>
                            <td className="mono">
                              {m.sender} → {m.recipient}
                            </td>
                            <td className="muted">{m.summary}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {runDetail.evaluation && (
                  <div className="card">
                    <h3>Evaluation Breakdown (Holdout-Isolated Hard Gates + Blind Judge)</h3>
                    <table>
                      <thead>
                        <tr>
                          <th>Check</th>
                          <th>Type</th>
                          <th>Result</th>
                          <th>Duration</th>
                          <th>Command</th>
                        </tr>
                      </thead>
                      <tbody>
                        {runDetail.evaluation.checks.map((c: any) => (
                          <tr key={c.name}>
                            <td className="mono">{c.name}</td>
                            <td>
                              {c.hard_gate ? (
                                <span className="badge warn">HARD GATE</span>
                              ) : (
                                <span className="badge">SOFT</span>
                              )}
                            </td>
                            <td>
                              {c.passed ? (
                                <span className="badge ok">PASS</span>
                              ) : (
                                <span className="badge err">FAIL</span>
                              )}
                            </td>
                            <td className="mono">{c.duration_ms}ms</td>
                            <td className="mono muted">{c.command}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {runDetail.evaluation.judge && (
                      <div style={{ marginTop: 12 }} className="muted">
                        <strong>
                          Blind Judge ({runDetail.evaluation.judge.evaluator_version}, non-sole-gate):
                        </strong>{' '}
                        score={runDetail.evaluation.judge.score} — {runDetail.evaluation.judge.rationale}
                      </div>
                    )}
                  </div>
                )}

                {/* Artifacts & Side-by-Side Run A/B Comparison */}
                <div className="card">
                  <div className="header" style={{ marginBottom: 10 }}>
                    <h3 style={{ margin: 0 }}>Artifacts & Side-by-Side Run Comparison</h3>
                    <div style={{ minWidth: 260 }}>
                      <select value={compareRunId} onChange={(e) => void handleCompareRun(e.target.value)}>
                        <option value="">Compare with another Run...</option>
                        {runs
                          .filter((r) => r.id !== runDetail.id && r.task_id === runDetail.task_id)
                          .map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.id} ({r.status} · {r.genome_id})
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>

                  <div className="row-actions" style={{ marginBottom: 12 }}>
                    {(runDetail.artifacts ?? []).map((a: any) => (
                      <button
                        key={a.id}
                        className="btn"
                        onClick={async () => {
                          const res = await apiFetch<any>(
                            `/api/v1/runs/${runDetail.id}/artifacts/${a.id}/content`,
                          );
                          setArtifactView({
                            kind: a.kind,
                            name: a.metadata_json?.filename ?? a.kind,
                            content: res.content,
                          });
                        }}
                      >
                        {a.kind}: {a.metadata_json?.filename ?? a.id}
                      </button>
                    ))}
                  </div>

                  {compareRunDetail ? (
                    <div className="grid-2">
                      <div>
                        <div className="muted mono" style={{ marginBottom: 6 }}>
                          Run A: {runDetail.id} ({runDetail.status} · quality=
                          {runDetail.evaluation?.metrics?.quality ?? '—'})
                        </div>
                        <UnifiedDiffViewer content={artifactView?.content ?? '# Select diff'} />
                      </div>
                      <div>
                        <div className="muted mono" style={{ marginBottom: 6 }}>
                          Run B: {compareRunDetail.id} ({compareRunDetail.status} · quality=
                          {compareRunDetail.evaluation?.metrics?.quality ?? '—'})
                        </div>
                        <UnifiedDiffViewer content={compareRunDiff} />
                      </div>
                    </div>
                  ) : (
                    artifactView && (
                      <>
                        <div className="muted mono" style={{ marginBottom: 6 }}>
                          {artifactView.name}
                        </div>
                        {artifactView.kind === 'git_diff' ? (
                          <UnifiedDiffViewer content={artifactView.content} />
                        ) : (
                          <pre className="code-block">{artifactView.content}</pre>
                        )}
                      </>
                    )
                  )}
                </div>

                <div className="card">
                  <div className="header" style={{ marginBottom: 8 }}>
                    <h3 style={{ margin: 0 }}>Trace Timeline ({runEvents.length} events)</h3>
                    <button className="btn" onClick={() => setShowTrace((v) => !v)}>
                      {showTrace ? 'Hide Trace' : 'Expand Trace'}
                    </button>
                  </div>
                  {showTrace && (
                    <pre className="code-block">
                      {runEvents
                        .map((e) => `#${e.sequence} [${e.timestamp}] ${e.type} ${JSON.stringify(e.payload)}`)
                        .join('\n')}
                    </pre>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {/* GENOME LAB */}
        {page === 'genomes' && (
          <div className="grid-2">
            <div className="card">
              <h3>Genome Registry ({genomes.length})</h3>
              <table>
                <thead>
                  <tr>
                    <th>Name / Lineage</th>
                    <th>Topology</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {genomes.map((g) => (
                    <tr key={g.id}>
                      <td>
                        <strong>{g.name}</strong> <span className="muted">v{g.version}</span>
                        <div className="mono muted">{g.hash.slice(0, 18)}…</div>
                        {g.parent_ids?.length > 0 && (
                          <div style={{ marginTop: 4 }}>
                            {g.parent_ids.map((pid: string) => (
                              <span key={pid} className="lineage-pill">
                                ↑ {pid}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="mono">{g.config.topology.type}</td>
                      <td>{statusBadge(g.status)}</td>
                      <td className="row-actions">
                        <button
                          className="btn"
                          onClick={() => {
                            setSelectedGenomeId(g.id);
                            setGenomeDiffs(null);
                          }}
                        >
                          Inspect
                        </button>
                        <button
                          className="btn primary"
                          onClick={() => void handleMutateGenome(g.id, 'reflective_mutation')}
                        >
                          <Sparkles size={12} /> Reflective
                        </button>
                        <button
                          className="btn"
                          onClick={() => void handleMutateGenome(g.id, 'topology_upgrade')}
                        >
                          Upgrade Topo
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card">
              <h3>Genome Lineage, Diff & Crossover Lab</h3>
              {selectedGenome ? (
                <>
                  <div style={{ marginBottom: 12 }}>
                    <strong>
                      {selectedGenome.name}@v{selectedGenome.version}
                    </strong>{' '}
                    <span className="mono muted">({selectedGenome.id})</span>
                    {selectedGenome.mutation_meta && (
                      <div className="notice" style={{ marginTop: 8 }}>
                        <div>
                          <strong>Operator:</strong>{' '}
                          <span className="mono">{selectedGenome.mutation_meta.operator}</span>
                        </div>
                        <div>
                          <strong>Rationale:</strong> {selectedGenome.mutation_meta.rationale}
                        </div>
                        {selectedGenome.mutation_meta.diagnosis && (
                          <div>
                            <strong>Diagnosis:</strong> {selectedGenome.mutation_meta.diagnosis.join(' | ')}
                          </div>
                        )}
                        {selectedGenome.mutation_meta.hypothesis && (
                          <div>
                            <strong>Hypothesis:</strong> {selectedGenome.mutation_meta.hypothesis}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="form-row">
                    <label>Compare Diff or Crossover with Partner Genome</label>
                    <div className="row-actions">
                      <select
                        style={{ flex: 1 }}
                        value={compareGenomeId}
                        onChange={(e) => void handleDiffGenomes(selectedGenome.id, e.target.value)}
                      >
                        <option value="">Select partner genome...</option>
                        {genomes
                          .filter((g) => g.id !== selectedGenome.id)
                          .map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}@v{g.version} ({g.id})
                            </option>
                          ))}
                      </select>
                      <button
                        className="btn primary"
                        disabled={!compareGenomeId}
                        onClick={() => void handleCrossoverGenomes(selectedGenome.id, compareGenomeId)}
                      >
                        Crossover A × B
                      </button>
                    </div>
                  </div>

                  {genomeDiffs && (
                    <div style={{ marginBottom: 12 }}>
                      <div className="stat-label" style={{ marginBottom: 6 }}>
                        Structured Genome Diff ({genomeDiffs.length} changed field(s))
                      </div>
                      <table>
                        <thead>
                          <tr>
                            <th>Field Path</th>
                            <th>Selected (A)</th>
                            <th>Partner (B)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {genomeDiffs.map((d: any) => (
                            <tr key={d.path}>
                              <td className="mono">{d.path}</td>
                              <td className="mono muted">{JSON.stringify(d.before)}</td>
                              <td className="mono">{JSON.stringify(d.after)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <pre className="code-block">{JSON.stringify(selectedGenome, null, 2)}</pre>
                </>
              ) : (
                <div className="muted">
                  Select a Genome to inspect immutable schema, reflective diagnosis, field-level diffs, and crossover.
                </div>
              )}
            </div>
          </div>
        )}

        {/* EXPERIMENTS */}
        {page === 'experiments' && (
          <>
            <div className="grid-2">
              <div className="card">
                <h3>New Controlled Experiment (Train + Holdout Split)</h3>
                <form onSubmit={handleCreateExperiment}>
                  <div className="form-row">
                    <label>Name *</label>
                    <input
                      value={expName}
                      onChange={(e) => setExpName(e.target.value)}
                      required
                      placeholder="H1: Single vs Coder-Reviewer with Holdout Generalization"
                    />
                  </div>
                  <div className="form-row">
                    <label>Research Hypothesis *</label>
                    <textarea
                      rows={2}
                      value={expHypothesis}
                      onChange={(e) => setExpHypothesis(e.target.value)}
                      required
                      placeholder="Reflective evolution & review loop improve pass@1 and generalize to holdout tasks"
                    />
                  </div>
                  <div className="form-row">
                    <label>Replicates (1-5)</label>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      value={expReplicates}
                      onChange={(e) => setExpReplicates(Number(e.target.value))}
                    />
                  </div>
                  <div className="form-row">
                    <label>Training Tasks (drives Pareto selection & failure diagnosis)</label>
                    <select
                      multiple
                      value={expSelectedTasks}
                      onChange={(e) =>
                        setExpSelectedTasks(Array.from(e.target.selectedOptions, (o) => o.value))
                      }
                    >
                      {tasks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="form-row">
                    <label>Holdout Validation Tasks (optional — anti-overfitting Promotion gate)</label>
                    <select
                      multiple
                      value={expValidationTasks}
                      onChange={(e) =>
                        setExpValidationTasks(Array.from(e.target.selectedOptions, (o) => o.value))
                      }
                    >
                      {tasks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="form-row">
                    <label>Initial Genomes (optional — defaults to first 2 genomes)</label>
                    <select
                      multiple
                      value={expSelectedGenomes}
                      onChange={(e) =>
                        setExpSelectedGenomes(Array.from(e.target.selectedOptions, (o) => o.value))
                      }
                    >
                      {genomes.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}@v{g.version} ({g.config.topology.type})
                        </option>
                      ))}
                    </select>
                  </div>
                  <button className="btn primary" type="submit">
                    Create Experiment
                  </button>
                </form>
              </div>

              <div className="card">
                <h3>Experiments ({experiments.length})</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {experiments.map((e) => (
                      <tr key={e.id}>
                        <td>
                          <strong>{e.name}</strong>
                          <div className="muted">{e.hypothesis}</div>
                          {e.validation_task_ids?.length > 0 && (
                            <span className="badge accent">
                              Train {e.task_ids.length} / Holdout {e.validation_task_ids.length}
                            </span>
                          )}
                        </td>
                        <td>{statusBadge(e.status)}</td>
                        <td className="row-actions">
                          <button className="btn" onClick={() => void openExperimentDetail(e.id)}>
                            View
                          </button>
                          <button className="btn primary" onClick={() => void handleStartExperiment(e.id)}>
                            Start
                          </button>
                          <button className="btn" onClick={() => void handleEvolveExperiment(e.id)}>
                            Evolve 1G
                          </button>
                          <button className="btn primary" onClick={() => void handleAutoEvolveExperiment(e.id)}>
                            <Sparkles size={12} /> Auto-Evolve
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {expSummary && (
              <div className="card">
                <div className="header" style={{ marginBottom: 12 }}>
                  <div>
                    <h3 style={{ margin: 0 }}>{expSummary.experiment.name}</h3>
                    <div className="muted">
                      Evaluator: {expSummary.experiment.evaluator_version} · Replicates:{' '}
                      {expSummary.experiment.replicates} · Generations: {expSummary.generations?.length ?? 0}
                    </div>
                  </div>
                  <div className="row-actions">
                    <button className="btn" onClick={() => void handleExport(expSummary.experiment.id, 'json')}>
                      <Download size={13} /> JSON
                    </button>
                    <button className="btn" onClick={() => void handleExport(expSummary.experiment.id, 'csv')}>
                      <Download size={13} /> CSV
                    </button>
                    <button
                      className="btn"
                      onClick={() => void handleExport(expSummary.experiment.id, 'markdown')}
                    >
                      <Download size={13} /> Markdown
                    </button>
                  </div>
                </div>

                {expSummary.candidates?.length > 0 && (
                  <div className="grid-2">
                    <ParetoScatterChart candidates={expSummary.candidates} />
                    <MultiObjectiveRadarChart candidates={expSummary.candidates} />
                  </div>
                )}

                <table>
                  <thead>
                    <tr>
                      <th>Genome</th>
                      <th>Topology</th>
                      <th>N</th>
                      <th>pass@1</th>
                      <th>Quality (95% CI)</th>
                      <th>Val Gate</th>
                      <th>Speed</th>
                      <th>Pareto Rank</th>
                      <th>Promote</th>
                    </tr>
                  </thead>
                  <tbody>
                    {expSummary.candidates.map((c: any) => (
                      <tr key={c.genome_id}>
                        <td>
                          <strong>{c.genome_name}</strong> <span className="muted">v{c.genome_version}</span>
                        </td>
                        <td className="mono">{c.topology}</td>
                        <td>{c.sample_size}</td>
                        <td className="mono">
                          {((c.stats?.pass_at_1 ?? c.hard_gate_pass_rate) * 100).toFixed(0)}%
                        </td>
                        <td className="mono">
                          {c.avg_quality.toFixed(3)}{' '}
                          <span className="muted">
                            [{c.stats?.quality_ci95_low?.toFixed(2) ?? '—'},{' '}
                            {c.stats?.quality_ci95_high?.toFixed(2) ?? '—'}]
                          </span>
                        </td>
                        <td className="mono">
                          {c.stats?.validation_hard_gate_pass_rate !== null &&
                          c.stats?.validation_hard_gate_pass_rate !== undefined
                            ? `${(c.stats.validation_hard_gate_pass_rate * 100).toFixed(0)}%`
                            : '—'}
                        </td>
                        <td className="mono">{c.avg_speed_ms}ms</td>
                        <td>
                          {c.pareto_rank === 1 ? (
                            <span className="badge ok">Rank 1 (Front)</span>
                          ) : (
                            <span className="badge">Rank {c.pareto_rank}</span>
                          )}
                        </td>
                        <td>
                          <button
                            className="btn"
                            onClick={() =>
                              void handleRequestPromotion(
                                c.genome_id,
                                expSummary.experiment.id,
                                expSummary.experiment.genome_ids?.[0],
                              )
                            }
                          >
                            Request
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {exportPreview && (
                  <pre className="code-block" style={{ marginTop: 14 }}>
                    {exportPreview}
                  </pre>
                )}
              </div>
            )}
          </>
        )}

        {/* EVOLUTION VIEW */}
        {page === 'evolution' && (
          <>
            <div className="notice">
              <strong>Multi-Objective Pareto & Statistical Policy (v0.2):</strong> Pareto Rank 1 preserves
              non-dominated tradeoffs across Quality, Reliability, Speed, Tool Efficiency, and Maintainability.
              Reflective mutation diagnoses training failures without peeking at holdout tests, and Promotion requires
              100% hard-gate + validation pass rates plus explicit human approval.
            </div>

            {expSummary?.candidates?.length > 0 && (
              <div className="grid-2">
                <ParetoScatterChart candidates={expSummary.candidates} />
                <MultiObjectiveRadarChart candidates={expSummary.candidates} />
              </div>
            )}

            <div className="card">
              <h3>Generations & Lineage {expSummary ? `— ${expSummary.experiment.name}` : ''}</h3>
              {expSummary?.generations?.length ? (
                expSummary.generations.map((g: any) => (
                  <div key={g.id} style={{ marginBottom: 16 }}>
                    <h4>
                      Generation {g.index} <span className="mono muted">({g.id})</span>
                    </h4>
                    <table>
                      <thead>
                        <tr>
                          <th>Genome ID</th>
                          <th>Pareto Rank</th>
                          <th>Hard Gate</th>
                          <th>Quality</th>
                          <th>Decision</th>
                          <th>Rationale</th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.population.map((p: any) => (
                          <tr key={p.genome_id}>
                            <td className="mono">{p.genome_id}</td>
                            <td>Rank {p.pareto_rank}</td>
                            <td>{(p.hard_gate_pass_rate * 100).toFixed(0)}%</td>
                            <td className="mono">{p.avg_quality}</td>
                            <td>
                              {p.selected ? (
                                <span className="badge ok">SELECTED</span>
                              ) : (
                                <span className="badge">ELIMINATED</span>
                              )}
                            </td>
                            <td className="muted">{p.selection_reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))
              ) : (
                <div className="muted">
                  Open an Experiment and click "Evolve 1G" or "Auto-Evolve" to generate lineage and Pareto selection
                  records.
                </div>
              )}
            </div>

            <div className="card">
              <h3>Human-Governed Promotions ({promotions.length})</h3>
              <table>
                <thead>
                  <tr>
                    <th>Promotion ID</th>
                    <th>Genome</th>
                    <th>Gate Eligible</th>
                    <th>Status</th>
                    <th>Reasons & Confidence</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {promotions.map((p) => (
                    <tr key={p.id}>
                      <td className="mono">{p.id}</td>
                      <td className="mono">{p.genome_id}</td>
                      <td>
                        {p.gate_result.eligible ? (
                          <span className="badge ok">YES</span>
                        ) : (
                          <span className="badge err">NO</span>
                        )}
                      </td>
                      <td>{statusBadge(p.status)}</td>
                      <td className="muted">{p.gate_result.reasons.join('; ')}</td>
                      <td className="row-actions">
                        {p.status === 'pending_approval' && p.gate_result.eligible && (
                          <button className="btn primary" onClick={() => void handleApprovePromotion(p.id)}>
                            <ShieldCheck size={14} /> Approve
                          </button>
                        )}
                        {p.status === 'pending_approval' && (
                          <button className="btn danger" onClick={() => void handleRejectPromotion(p.id)}>
                            <XCircle size={14} /> Reject
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {promotions.length === 0 && (
                    <tr>
                      <td colSpan={6} className="muted">
                        No promotion requests yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* BENCHMARK HUB */}
        {page === 'benchmark' && (
          <div className="grid-2">
            <div className="card">
              <div className="header" style={{ marginBottom: 10 }}>
                <h3 style={{ margin: 0 }}>v0.2 Multi-Category Benchmark Suite</h3>
                <button className="btn primary" onClick={() => void handleSeedBenchmarkSuite()}>
                  <Sparkles size={13} /> Seed All 4 Benchmark Tasks
                </button>
              </div>
              <p className="muted">
                Self-contained Git fixture repositories with immutable public unit tests and physically isolated holdout
                boundary tests.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Benchmark Task</th>
                    <th>Category</th>
                    <th>Protection</th>
                  </tr>
                </thead>
                <tbody>
                  {benchmarkSuite.map((b) => (
                    <tr key={b.key}>
                      <td>
                        <strong>{b.title}</strong>
                        <div className="muted">{b.description}</div>
                      </td>
                      <td>
                        <span className="badge">{b.category}</span>
                      </td>
                      <td className="mono muted">Holdout + Immutable</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card">
              <h3>Git Commit-to-Task Harvester</h3>
              <p className="muted">
                Turn any historical bugfix or feature commit in a local Git repository into a reproducible ORCA Task
                pinned to its parent commit (`commit~1`).
              </p>
              <form onSubmit={handleHarvestCommit}>
                <div className="form-row">
                  <label>Local Git Repository Path *</label>
                  <input
                    value={harvestRepo}
                    onChange={(e) => setHarvestRepo(e.target.value)}
                    required
                    placeholder="/path/to/local/git/repo"
                  />
                </div>
                <div className="form-row">
                  <label>Target Commit Ref (defaults to HEAD)</label>
                  <input
                    value={harvestRef}
                    onChange={(e) => setHarvestRef(e.target.value)}
                    placeholder="HEAD or commit SHA"
                  />
                </div>
                <div className="form-row">
                  <label>Verification Test Command (optional — auto-inferred if omitted)</label>
                  <input
                    value={harvestTestCmd}
                    onChange={(e) => setHarvestTestCmd(e.target.value)}
                    placeholder="npm test"
                  />
                </div>
                <button className="btn primary" type="submit">
                  Harvest Commit → ORCA Task
                </button>
              </form>
            </div>
          </div>
        )}

        {/* SETTINGS */}
        {page === 'settings' && (
          <div className="grid-2">
            <div className="card">
              <h3>Runtime Adapter Capability Matrix</h3>
              {(health?.providers ?? []).map((p: any) => (
                <div
                  key={p.adapter_name}
                  style={{ marginBottom: 14, paddingBottom: 12, borderBottom: '1px solid var(--border)' }}
                >
                  <div className="row-actions" style={{ justifyContent: 'space-between' }}>
                    <strong>
                      {p.adapter_name} <span className="muted mono">v{p.adapter_version}</span>
                    </strong>
                    {p.available ? (
                      <span className="badge ok">AVAILABLE</span>
                    ) : (
                      <span className="badge warn">UNAVAILABLE (FALLBACK READY)</span>
                    )}
                  </div>
                  <div className="muted" style={{ margin: '4px 0' }}>
                    {p.availability_reason}
                  </div>
                  <div className="mono muted">
                    streaming={String(p.streaming)} · resume={String(p.session_resume)} · tool_events=
                    {String(p.tool_events)} · usage={String(p.usage_reporting)} · cancel={String(p.cancellation)}
                  </div>
                </div>
              ))}
            </div>

            <div className="card">
              <h3>Execution, Lifecycle & Local Storage</h3>
              {settings && (
                <>
                  <div className="form-row">
                    <label>Max Concurrent Runs (1–3 for 16GB Apple Silicon baseline)</label>
                    <input
                      type="number"
                      min={1}
                      max={3}
                      defaultValue={settings.execution.maxConcurrentRuns}
                      onBlur={async (e) => {
                        await apiFetch('/api/v1/settings', {
                          method: 'PATCH',
                          body: JSON.stringify({ maxConcurrentRuns: Number(e.target.value) }),
                        });
                        notify('Updated max concurrency');
                        await refreshAll();
                      }}
                    />
                  </div>
                  <div className="form-row">
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={Boolean(settings.execution.autoCleanupWorktrees)}
                        onChange={async (e) => {
                          await apiFetch('/api/v1/settings', {
                            method: 'PATCH',
                            body: JSON.stringify({ autoCleanupWorktrees: e.target.checked }),
                          });
                          notify(`Auto-cleanup worktrees: ${e.target.checked ? 'ON' : 'OFF'}`);
                          await refreshAll();
                        }}
                      />
                      Auto-cleanup Git Worktrees after saving checksummed Diff & Evaluation artifacts
                    </label>
                  </div>
                  <div style={{ marginBottom: 14 }}>
                    <button
                      className="btn danger"
                      onClick={async () => {
                        const res = await apiFetch<any>('/api/v1/sandbox/prune', {
                          method: 'POST',
                          body: JSON.stringify({}),
                        });
                        notify(`Pruned ${res.pruned_count} inactive worktree directory(s)`);
                      }}
                    >
                      <Trash2 size={13} /> Prune Inactive Worktrees Now
                    </button>
                  </div>
                  <div className="muted mono">DB: {settings.paths.dbPath}</div>
                  <div className="muted mono">Artifacts: {settings.paths.artifactsDir}</div>
                  <div className="muted mono">Worktrees: {settings.paths.worktreesDir}</div>
                  <div className="muted" style={{ marginTop: 10 }}>
                    Budget thresholds: warn {settings.budget.warningThreshold * 100}% · stop non-critical{' '}
                    {settings.budget.stopNoncriticalThreshold * 100}% · hard stop{' '}
                    {settings.budget.hardStopThreshold * 100}%
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
