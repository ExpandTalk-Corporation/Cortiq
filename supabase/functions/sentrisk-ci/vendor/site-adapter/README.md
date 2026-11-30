# Vendored @sentrisk/site-adapter 0.2.0

Generated file. Do not edit: replace the whole folder to update.

- Package: @sentrisk/site-adapter 0.2.0 (MIT)
- Source: https://github.com/ExpandTalk-Corporation/sentrisk-site-adapter/releases/download/v0.2.0/sentrisk-site-adapter-0.2.0.tgz (folder `package/dist/deno/`)
- mod.js sha-256: e6219414588b153c573c215e1619fbd521b36d8c63a617dc3b420878f5f05edd

## Use in a Supabase Edge Function

Copy this folder to `supabase/functions/<function>/vendor/site-adapter/` and import by relative path:

```ts
import { createSentriskHandler, supabaseStorage, withRules, withSources } from './vendor/site-adapter/mod.js';
```

mod.js has no imports at all (zod is bundled in), so it needs neither npm nor network access.
Types are inferred from the JavaScript; the exact types are in the package's `dist/index.d.ts`.

## Update

1. Download the tarball of the new release and extract `package/dist/deno/`.
2. Replace this folder with it and check that the sha-256 above matches `mod.js`.
3. Deploy the function again.
