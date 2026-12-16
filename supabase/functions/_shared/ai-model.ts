// The default Claude model. Platform-key features (dashboard and KPI insights, bot review) use it unless the
// CLAUDE_MODEL secret overrides it per deployment. The BYOK assistant (ai-assistant) uses the customer's own
// model choice (company_secrets.ai_model) and falls back to this default when none is set; CLAUDE_MODEL does not apply.
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5';
