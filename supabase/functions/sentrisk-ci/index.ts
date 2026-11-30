// SentriSK site contract v1 for cortiq.se (@sentrisk/site-adapter 0.2.0, vendored: no npm).
// SentriSK reads the marketing pages and queues title/description suggestions in
// sentrisk_proposals; nothing is applied automatically. Auth: the x-sentrisk-ci-key header (SENTRISK_CI_KEY), so
// verify_jwt = false in config.toml.
import { createClient } from '../_shared/supabase.ts';
import { createSentriskHandler, supabaseProposals } from './vendor/site-adapter/mod.js';
import { marketingStorage } from './storage.ts';

const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

Deno.serve(createSentriskHandler({
  key: Deno.env.get('SENTRISK_CI_KEY'),
  storage: marketingStorage(supabaseProposals(client)),
  platform: 'vite-react',
}));
