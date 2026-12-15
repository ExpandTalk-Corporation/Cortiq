// Whether the Overview can say anything about AI visits in a period. AI visits come from server-side
// adapters (ai_bot_traffic.source = 'server_log') or from the browser bot layer, which runs only after
// analytics consent. With neither in the period a zero is missing data, not an observed zero, and a
// comparison with a period that was measured is not meaningful. No '@/' imports: tests import this file.

export type AiVisitsStatus = 'measured' | 'not_measured';

export function aiVisitsStatus(p: { currentAi: number; consentedVisits: number; serverHits: number }): AiVisitsStatus {
  return p.currentAi > 0 || p.serverHits > 0 || p.consentedVisits > 0 ? 'measured' : 'not_measured';
}
