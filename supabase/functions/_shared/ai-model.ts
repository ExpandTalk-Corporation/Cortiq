// The default Claude model. Platform-key features (dashboard and KPI insights, bot review) use it unless the
// CLAUDE_MODEL secret overrides it per deployment. The BYOK assistant (ai-assistant) uses the customer's own
// model choice (company_secrets.ai_model) and falls back to this default when none is set; CLAUDE_MODEL does not apply.
// Claude Opus 5.6 needs 30-day data retention at Anthropic (DPA.md 6.1); an account under zero data retention uses
// claude-opus-5-5.
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-6';
// Short, high-volume notes (geo-analyze).
export const FAST_CLAUDE_MODEL = 'claude-haiku-5-5';
