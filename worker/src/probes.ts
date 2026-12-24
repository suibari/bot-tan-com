/**
 * Worker が自分で外から確認する部品（tiles.ts の source: 'probe'）。bot-tan-com #18。
 *
 * /health（bot-tan-core）とは別に、毎分 URL へ GET して ok / down を決める。
 * 配信先（Vercel・Cloudflare Workers・自前サーバー）に依存しないよう、見るのは
 * HTTP の結果と、必要なら本文の決まった文字列だけ。本文やエラー文は保存しない。
 */
import type { PartId, PartState } from './tiles';

export const PROBE_TIMEOUT_MS = 10_000;
export const PROBE_RETRY_DELAY_MS = 5_000;

export interface ProbeConfig {
  part: PartId;
  url: string;
  /** 指定すると、本文（前後の空白を除く）がこれと一致したときだけ ok。省略時は 2xx なら ok。 */
  expectBody?: string;
}

export const PROBES: readonly ProbeConfig[] = [
  // クライアント配信。リダイレクトは追い、最後が 2xx なら ok。
  { part: 'nagi-client', url: 'https://nagi.suibari.com/' },
  // 共有画像（OG）。鍵なしで "ok" を返す（Cloudflare Tunnel 経由で Zorin の 127.0.0.1:8790）。
  { part: 'nagi-og', url: 'https://nagi-og.suibari.com/healthz', expectBody: 'ok' },
];

export interface ProbeDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  wait: (ms: number) => Promise<void>;
}

async function tryProbe(probe: ProbeConfig, deps: ProbeDeps): Promise<boolean> {
  try {
    const response = await deps.fetch(probe.url, {
      headers: { 'user-agent': 'bot-tan-status-worker' },
      redirect: 'follow',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    if (probe.expectBody === undefined) {
      await response.body?.cancel();
      return true;
    }
    const text = await response.text();
    return text.trim() === probe.expectBody;
  } catch {
    return false;
  }
}

/** 1つの URL を確認する。失敗したら5秒後に1回だけ再試行し、それでも駄目なら down。 */
export async function runProbe(probe: ProbeConfig, deps: ProbeDeps): Promise<PartState> {
  if (await tryProbe(probe, deps)) return 'ok';
  await deps.wait(PROBE_RETRY_DELAY_MS);
  return (await tryProbe(probe, deps)) ? 'ok' : 'down';
}

/** 全部の外形監視を並べて走らせ、部品 ID → 状態 を返す。 */
export async function runProbes(deps: ProbeDeps, probes: readonly ProbeConfig[] = PROBES): Promise<Record<string, PartState>> {
  const states = await Promise.all(probes.map((probe) => runProbe(probe, deps)));
  return Object.fromEntries(probes.map((probe, i) => [probe.part, states[i]!]));
}
