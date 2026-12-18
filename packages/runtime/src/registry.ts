import type { AdapterCapabilities, GenomeConfig } from '@orca-genesis/domain';
import type { RuntimeAdapter } from './interface.js';
import { ClaudeCodeRuntimeAdapter } from './claude-adapter.js';
import { CodexRuntimeAdapter } from './codex-adapter.js';
import { MockCodexAdapter } from './mock-adapter.js';

export class AdapterRegistry {
  private readonly adapters = new Map<string, RuntimeAdapter>();

  constructor(
    private readonly preferMock = false,
    codexBinary = 'codex',
    claudeBinary = 'claude',
  ) {
    this.register(new CodexRuntimeAdapter(codexBinary));
    this.register(new ClaudeCodeRuntimeAdapter(claudeBinary));
    this.register(new MockCodexAdapter());
  }

  register(adapter: RuntimeAdapter): void {
    this.adapters.set(adapter.name, adapter);
  }

  get(name: string): RuntimeAdapter | undefined {
    return this.adapters.get(name);
  }

  /**
   * Resolves the appropriate adapter for a Genome.
   * Uses real Codex adapter when provider === 'codex' and Codex CLI is installed (unless preferMock is set);
   * gracefully falls back to mock-codex if Codex CLI is unavailable and fallback is allowed.
   */
  async resolveForGenome(genome: GenomeConfig, allowMockFallback = true): Promise<RuntimeAdapter> {
    if (genome.model.provider === 'mock' || this.preferMock) {
      return this.adapters.get('mock-codex')!;
    }
    const targetName = genome.model.provider === 'claude' ? 'claude' : 'codex';
    const target = this.adapters.get(targetName) ?? this.adapters.get('codex')!;
    const caps = await target.getCapabilities();
    if (caps.available) {
      return target;
    }
    if (allowMockFallback) {
      return this.adapters.get('mock-codex')!;
    }
    return target;
  }

  async listCapabilities(): Promise<AdapterCapabilities[]> {
    const results: AdapterCapabilities[] = [];
    for (const adapter of this.adapters.values()) {
      results.push(await adapter.getCapabilities());
    }
    return results;
  }
}
