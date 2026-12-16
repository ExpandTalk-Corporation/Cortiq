# Frågor till extern jurist: CortIQ:s integritetspolicy (december 2026)

**Status:** underlag för extern rådgivning · Sammanställt 4 december 2026 · Inte juridisk rådgivning.
Underlag: `src/content/privacy.ts` (engelska), `src/content/privacy-sv.ts` (svenska), `DPA.md` (version 1.7),
`docs/legal/TIA-2026-10-14.md`, `docs/legal/2026-11-geo-worker-review.md`, `public/spa-tracking.js`.

Policyn har granskats av jurist-agenten. De här frågorna kan den inte avgöra själv. Svaren styr texten i
avsnitt 9 (mottagare), 10 (överföringar), avsnittet om dataskyddsombud och avsnitt 8 (igenkänning i full mode).

---

## L1. Överföringar till tredje land

**Läge i dag** (fakta kontrollerade 4 december 2026 mot leverantörernas egna sidor):

| Leverantör | Roll | Var uppgifterna finns | Överföringsgrund vi har belägg för |
|---|---|---|---|
| Supabase, Inc. (USA) | Databas, inloggning, serverfunktioner | AWS Stockholm | SCC modul 2 och 3 + UK Addendum i Supabases DPA. Ingen DPF-certifiering nämns; sannolikt inte certifierad (ej kontrollerat i DPF-listan) |
| Cloudflare, Inc. (USA) | Worker för spårningsskript, aggregatskript och banner; kundens edge-loggar om kunden slår på det | Globalt nät | DPF (aktiv, omcertifiering 2027-09-15) + SCC i Cloudflares DPA |
| Resend (USA) | E-postutskick | USA | DPF + SCC |
| Anthropic, PBC (USA) | AI-insikter, bara aggregerad statistik | USA | SCC modul 3 |
| Browserless, Inc. (USA) | Webbläsare för Tracking Check och skärmbilder | Körs i Amsterdam, men Browserless lagrar och vidarebefordrar uppgifter i USA | DPA finns bara på Enterprise-plan. SCC och DPF nämns inte |
| Telegram, webhooks | Larmkanaler som kunden själv väljer | Kundens val | Kunden ansvarar (DPA 6.2) |

Tracking Check är i dag spärrat till vårt eget team (allowlist i serverfunktionen, kontrollerat 4 december 2026).
Browserless får bara adressen till sidan som kontrolleras.

**Frågor:**
1. Räcker SCC utan DPF för Supabase, med tanke på att uppgifterna lagras i Stockholm men ett amerikanskt bolag kan
   komma åt dem? Vad måste TIA:n från 14 oktober 2026 kompletteras med (Cloudflare saknas i den sedan tidigare)?
2. Browserless: är vår nuvarande användning (bara egna kontroller, bara sid-URL:er) en överföring av
   personuppgifter över huvud taget? Vad krävs innan verktyget öppnas för kunder: Enterprise-DPA med SCC, eller
   byte till en EU-leverantör?
3. Är det rätt att larmkanaler (Telegram, webhooks) ligger i DPA 6.2 som kundens egna tjänster, och inte som våra
   underbiträden? Larmen kan innehålla trunkerad IP-adress, land, user-agent-kategori och hänvisande sida.
4. Policyn säger "Du kan få en kopia av skyddsåtgärderna genom att mejla info@expandtalk.se". Räcker det enligt
   artikel 13.1 f, eller ska länkar till respektive DPA finnas i policyn?

## L2. Dataskyddsombud (artikel 37)

**Läge i dag:** policyn säger att vi har bedömt att vi inte är skyldiga att utse dataskyddsombud. CortIQ har i dag
ett fåtal användare. Som biträde behandlar vi besöksdata åt kunderna; i full mode, efter samtycke, med igenkänning
mellan besök och en besöksprofil (avsnitt 8 i policyn).

**Frågor:**
1. Kan CortIQ som biträde bli skyldigt att utse ombud enligt artikel 37.1 b ("regelbunden och systematisk
   övervakning i stor omfattning") när antalet kundsajter växer? Vilka mått bör vi följa (antal sajter, besökare,
   andel full mode) och var går gränsen ungefär?
2. Hur ska bedömningen dokumenteras för att stå sig vid tillsyn, och hur ofta ska den göras om?
3. Behöver vi en konsekvensbedömning (artikel 35) för full mode som biträde, eller är det enbart kundens sak?

## L3. Hash av webbläsaregenskaper i full mode och 9 kap. 28 § LEK

**Läge i dag:** i full mode, och först efter samtycke till statistik, läser spårningsskriptet User-Agent, skärm- och
fönsterstorlek, tidszon, språk och plattform och räknar fram en hash med ett hemligt värde per webbplats. Samma
webbläsare får alltså olika värden på olika webbplatser. Hashen används för att känna igen webbläsaren mellan besök
på samma webbplats och koppla sidvisningar, sessioner och konverteringar till en besöksprofil. Canvas och WebGL
används inte. Cookieless mode bygger ingen profil.

Vår bedömning: att läsa egenskaperna med JavaScript är åtkomst till information i terminalutrustningen enligt
artikel 5.3 i eDataskyddsdirektivet (jfr EDPB:s riktlinjer 2/2023), alltså 9 kap. 28 § lagen (2022:482) om
elektronisk kommunikation. Därför sker det bara efter samtycke.

**Frågor:**
1. Stämmer bedömningen att 9 kap. 28 § är tillämplig, och att samtycket till "statistik" kan täcka igenkänning mellan
   besök om bannern säger det uttryckligen? Vi uppdaterar bannerns statistiktext på 13 språk så att den nämner
   igenkänning mellan besök i full mode (separat ändring).
2. Bör igenkänningen ha ett eget samtyckesval, skilt från vanlig statistik, med tanke på att den innebär profilering?
3. Räcker informationen i policyn (avsnitt 8) om profileringen enligt artiklarna 13–14 och 21, eller behövs mer om
   logiken och konsekvenserna?

## L4. Mindre frågor

1. Policyn säger att den engelska versionen gäller om versionerna skiljer sig åt. Håller det mot svenska
   konsumenter och mot artikel 12 (begriplig information)?
2. E-post sparas upp till 2 år efter att ärendet är avslutat. Rimligt med hänsyn till preskription och bokföring,
   eller för länge för ärenden utan avtal?
3. Åtkomstloggar hos webbhotellet för cortiq.se: grund berättigat intresse. Vi har ännu inte fått webbhotellets
   lagringstid bekräftad. Räcker "leverantörens egen lagringstid" tills vidare?
