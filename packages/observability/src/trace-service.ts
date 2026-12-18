import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { OrcaRepository } from '@orca-genesis/database';
import type {
  ArtifactRecord,
  TraceEventEnvelope,
  TraceEventSource,
  TraceEventType,
} from '@orca-genesis/domain';
import { generateId, nowIso, redactSecrets, redactString, sha256 } from '@orca-genesis/shared';

export type TraceListener = (event: TraceEventEnvelope) => void;

/**
 * M08 Trace & Observatory Service
 * - Orders events per run_id + sequence
 * - Redacts secrets before persisting to SQLite
 * - Broadcasts to WebSocket subscribers on run:{run_id} and experiment:{experiment_id}
 * - Manages Artifact files with SHA-256 checksums
 */
export class TraceService {
  private readonly emitter = new EventEmitter();
  private readonly seqCounters = new Map<string, number>();

  constructor(
    private readonly repo: OrcaRepository,
    private readonly artifactsDir: string,
  ) {
    this.emitter.setMaxListeners(200);
    fs.mkdirSync(this.artifactsDir, { recursive: true });
  }

  emit(params: {
    runId: string;
    experimentId?: string | null;
    type: TraceEventType;
    source: TraceEventSource;
    payload: Record<string, unknown>;
  }): TraceEventEnvelope {
    let seq = this.seqCounters.get(params.runId);
    if (seq === undefined) {
      seq = this.repo.getLastTraceSequence(params.runId);
    }
    seq += 1;
    this.seqCounters.set(params.runId, seq);

    const envelope: TraceEventEnvelope = {
      event_id: generateId('evt'),
      run_id: params.runId,
      ...(params.experimentId ? { experiment_id: params.experimentId } : {}),
      sequence: seq,
      type: params.type,
      timestamp: nowIso(),
      source: params.source,
      payload: redactSecrets(params.payload),
    };

    const persisted = this.repo.appendTrace(envelope);
    this.emitter.emit(`run:${params.runId}`, persisted);
    if (params.experimentId) {
      this.emitter.emit(`experiment:${params.experimentId}`, persisted);
    }
    this.emitter.emit('all', persisted);
    return persisted;
  }

  subscribeRun(runId: string, listener: TraceListener): () => void {
    const channel = `run:${runId}`;
    this.emitter.on(channel, listener);
    return () => this.emitter.off(channel, listener);
  }

  subscribeExperiment(experimentId: string, listener: TraceListener): () => void {
    const channel = `experiment:${experimentId}`;
    this.emitter.on(channel, listener);
    return () => this.emitter.off(channel, listener);
  }

  subscribeAll(listener: TraceListener): () => void {
    this.emitter.on('all', listener);
    return () => this.emitter.off('all', listener);
  }

  saveArtifact(params: {
    runId: string;
    kind: ArtifactRecord['kind'];
    filename: string;
    content: string;
    metadata?: Record<string, unknown>;
  }): ArtifactRecord {
    const safeContent = redactString(params.content);
    const runDir = path.join(this.artifactsDir, params.runId);
    fs.mkdirSync(runDir, { recursive: true });
    const safeFilename = path.basename(params.filename);
    const filePath = path.join(runDir, safeFilename);
    fs.writeFileSync(filePath, safeContent, 'utf8');

    const record: ArtifactRecord = {
      id: generateId('art'),
      run_id: params.runId,
      kind: params.kind,
      path: filePath,
      checksum: `sha256:${sha256(safeContent)}`,
      metadata_json: redactSecrets({
        filename: safeFilename,
        bytes: Buffer.byteLength(safeContent, 'utf8'),
        ...(params.metadata ?? {}),
      }),
      created_at: nowIso(),
    };

    return this.repo.createArtifact(record);
  }
}
