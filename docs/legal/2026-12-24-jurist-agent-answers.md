# Svar från jurist-agenten: DPA 1.10 och L14–L16 (kontextuell integritetsrisk)

> **Detta är underlag, inte ett juristgodkännande.** Texten är skriven av en AI-agent den 24 december 2026. Den är tänkt
> som förberedelse för en mänsklig jurist och ersätter inte rådgivning i ett enskilt ärende. Ingen spärr får hävas och
> inget kundbesked anses juridiskt prövat enbart på grund av den här filen. Status: `reviewed_agent`.

> **Åtgärdat 24 december 2026 (DPA 1.11):** textfelen i tabellen "Avvikelser", varselregeln (A1), TIA:n (A2), rubrikraden
> för obekräftade sidor (L14), samtyckestexten (L15), `request_before_consent` (L16 a) samt noindex-huvud, kolumnordning
> och kontaktväg i delade rapporter (L16 b). Frågorna heter nu CR-L14 till CR-L16. A3: kontrollen den 24 december visade
> att alla sajter ägs av ett konto i bolaget. Det finns inga externa kunder, så inget mejl skickas.
> Kvar för en mänsklig jurist: listan sist i filen. Villkoren avsnitt 5 mot branschinställningen är inte ändrat.

Förkortningar: DPA = CortIQ:s personuppgiftsbiträdesavtal (`DPA.md` 1.10). GDPR = EU:s dataskyddsförordning. LEK = lagen
(2022:482) om elektronisk kommunikation. EDPB = Europeiska dataskyddsstyrelsen. IMY = Integritetsskyddsmyndigheten.
PTS = Post- och telestyrelsen. TIA = bedömning av överföring till tredjeland.

Hänvisningar som [K1] går till källistan sist i filen.

## Sammanfattning

| Fråga | Kort svar | Säkerhet |
|---|---|---|
| A1. Ändrad roll för listat underbiträde | Ja, sannolikt enligt DPA:ns egen ordalydelse. Artikel 28.2 kräver det inte uttryckligen | Medel |
| A2. "Not material" | Håller för e-posten (Resend). Håller inte säkert för botgranskningen (Anthropic). Frågan avgör inte heller varslet: DPA 6.2 har en egen regel | Medel |
| A3. Hur kunder informeras | Aktivt, med e-post, som en rättelse. Textförslag finns nedan. Kontrollera först om det finns externa kunder | Hög för formen, medel för följderna |
| L14. Obekräftat förslag på "Very high" | Går att försvara för den inloggade ägaren om förslaget är huvudsaken och nivån villkorad. Dagens rubrikrad är för stark | Medel |
| L15. Samtycke och artikel 9.2 a | Säg att testet inte kan se om valet uppfyller kraven på uttryckligt samtycke. Dagens text är i huvudsak rätt | Hög för rättsläget, medel för texten |
| L16 a. Anrop utan lagring eller åtkomst | Utan åtkomst gäller inte 9 kap. 28 § LEK, men få webbläsaranrop hamnar säkert där. GDPR prövas alltid för sig | Medel |
| L16 b. Bedömningar om andras sajter | Delning av nivå 1–4 har medelhög risk. Marknadsför inte verktyget för konkurrentanalys före juristsvar | Medel för Sverige, låg för utlandet |
| Spärren `privacy_risk_test_sites` | **Ska ligga kvar** | Hög |

---

## Del A – DPA 1.10

### A1. Omfattar "any intended change to the sub-processor list" (6.2) en ändrad roll?

**Kort svar:** Ja, sannolikt. Artikel 28.2 GDPR nämner bara tillägg och ersättning, men DPA:n lovar mer än lagen kräver.
Räkna med 30 dagars förhandsbesked när ett listat underbiträde får en ny uppgift som innebär ny behandling av
kundens data.

**Grund**

- *Lagen.* Vid allmänt tillstånd ska biträdet informera om planerade ändringar "concerning the addition or replacement of
  other processors" (artikel 28.2) [K1]. En ny roll för ett redan godkänt biträde nämns inte. EU-kommissionens
  standardklausul 7.7, alternativ 2, har samma avgränsning [K2].
- *Avtalet.* DPA 6.2, sista stycket, gäller "any intended change to the sub-processor list". DPA 3.4 gäller "any intended
  changes to sub-processors". Listan i 6.1 har en egen kolumn för roll. En ändrad roll ändrar alltså listan.
- *EDPB.* Biträdet ska aktivt informera om varje ändring av listan, "i.e. in particular of each new envisaged
  sub-processor" (riktlinjer 07/2020, fotnot 54 till punkt 128). Listan ska enligt punkt 152 visa var biträdena finns, vad
  de ska göra och vilka skyddsåtgärder som finns [K3]. Yttrande 22/2024, punkt 29, säger att biträdet bör beskriva den
  behandling som underbiträdet anförtros [K4].
- *Egen praxis.* `2026-11-geo-worker-review.md` behandlade en utvidgad roll för ett listat underbiträde som ett nytt
  underbiträde. En annan linje nu behöver kunna förklaras.

**Säkerhetsgrad:** medel.

**Vad som talar emot**

- Nästa mening i 6.2 ger bara rätt att invända mot "a new sub-processor". Det kan tala för att hela stycket gäller nya
  biträden.
- EDPB:s fotnot säger "in particular" om nya biträden. Den avgör inte frågan om ändrad roll.
- Alla textändringar kan inte rimligen utlösa varsel. Ett förtydligande utan ny behandling bör falla utanför.

**Gör nu**

- Använd en arbetsregel: ny behandling, ny datakategori, ny plats eller ny överföringsgrund ger 30 dagars varsel. En rent
  språklig ändring gör det inte.
- Låt kunden invända även mot en ändrad roll, tills avtalet säger något annat.
- Föreslå tydligare text i nästa DPA-version. Förslag: *"CortIQ will notify the Customer at least 30 days in advance before
  it adds or replaces a sub-processor, or gives a listed sub-processor a new role that involves additional processing of the
  Customer's personal data. The Customer may object within 14 days of the notification."*
- Flytta stycket till en egen rubrik. I dag ligger det under 6.2, som handlar om tjänster som *inte* är underbiträden.

**Till mänsklig jurist:** tolkningen av 6.2, och om en snävare varselregel kan införas för befintliga kunder utan varsel.

### A2. Håller slutsatsen "not material" enligt villkorens avsnitt 12?

**Kort svar:** Delvis. För Resend är den rimlig, eftersom utskicken är avstängda tills kunden slår på dem. För
botgranskningen hos Anthropic är den osäker, och motiveringen i DPA:ns sidfot täcker den inte. Dessutom är "material" fel
fråga för varslet: DPA 6.2 har ingen väsentlighetströskel, och DPA:n går före villkoren i frågor om personuppgifter.

**Grund**

- Villkorens avsnitt 12 (`src/content/legal.ts`) kräver e-post minst 30 dagar före en väsentlig ändring. Övriga ändringar
  gäller vid publicering. "Material" definieras inte.
- DPA:n anger i inledningen att den går före villkoren vid konflikt om personuppgifter. Ett "nej" enligt avsnitt 12 tar
  därför inte bort varselskyldigheten i 6.2.
- Bedömning per ändring:

| Ändring i 1.10 | Väsentlig? | Skäl |
|---|---|---|
| Resend: larm och veckorapport | Sannolikt nej | Opt-in per sajt. Kundens val fungerar som instruktion |
| Anthropic: botgranskning | Osäkert, hanteras som ja | User agent, land och sökvägar per bot går till USA. Det är andra uppgifter än de som raden tidigare angav |
| Anthropic: 30 dagars lagring | Sannolikt nej som ändring av risken, men ska informeras | Raden anger redan upp till 30 dagar som leverantörens standard. Skillnaden är att det nu är ett krav för standardmodellen |

- Granskningen startar bara när kunden klickar på "Run analysis". Det talar för låg risk. En knapp som inte berättar att
  uppgifter går till Anthropic är däremot en svag "documented instruction" enligt artikel 28.3 a [K1]. Den visade koden i
  kortet säger "AI review", men namnger inte leverantören.
- Oklara eller oskäliga avtalsvillkor är en risk för den som har skrivit dem. 36 § avtalslagen (1915:218) gör det möjligt
  att jämka oskäliga villkor, även mellan företag [K5]. Jag har inte kontrollerat någon praxis om standardavtal.

**Säkerhetsgrad:** medel. Hög för att DPA 6.2 gäller vid sidan av avsnitt 12.

**Vad som talar emot**

- Leverantör, plats och överföringsgrund är oförändrade, och inga IP-adresser skickas.
- Uppgifterna gäller trafik som har klassats som botar, och ofta inte någon fysisk person.

**Gör nu**

- Använd inte "not material" som skäl för att avstå från besked om botgranskningen.
- Ändra motiveringen i nästa version. Den nuvarande bygger på att e-posten är avstängd och säger inget om granskningen.
- Komplettera TIA:n: avsnitt 3 saknar botgranskningen och 30-dagarslagringen, och avsnitt 2 saknar larm och veckorapport.
- Skriv vid knappen: "Runs an AI review by Anthropic (USA). See DPA 6.1."

**Till mänsklig jurist:** väsentlighetsbedömningen, och hur ändringar av villkoren kan bli bindande för befintliga kunder
genom fortsatt användning.

### A3. Hur bör befintliga kunder informeras om botgranskningen?

**Kort svar:** Med ett eget mejl till kontots adress. Kalla det en rättelse, inte ett förhandsbesked: behandlingen har redan
skett. Ge kunden samma rätt att invända som för en ny roll.

**Börja här: finns det externa kunder?** `docs/runbooks/geo-edge-worker.md` anger att en kontroll den 18 november 2026
visade att bolaget självt var enda personuppgiftsansvariga. Kontrollen är fem veckor gammal, och jag har inte gjort om den.

- **Inga externa kunder:** inget mejl behövs. Anteckna datum och resultat. Nya kunder accepterar 1.10 när de skapar konto.
- **Minst en extern kund:** skicka mejlet nu. Låt botgranskningen vara avstängd för kunden till dess att 30 dagar har gått
  eller kunden har svarat ja. Det är den försiktiga vägen, inte ett krav som jag har hittat uttryckligen i lagen.

**Grund**

- Ett uppdaterat dokument räcker inte. EDPB skriver att det inte är tillräckligt att bara ge tillgång till en lista som
  uppdateras; biträdet ska aktivt informera (07/2020, punkt 128 och fotnot 54) [K3].
- Villkorens avsnitt 13 anger att meddelanden skickas till kontots e-postadress.
- Kunden behöver uppgiften för egen information till besökare om mottagare (artikel 13.1 e) och för sitt register
  (artikel 30.1 d). EDPB pekar på båda i yttrande 22/2024, punkt 30 [K4].
- Biträdet ska kunna visa att skyldigheterna följs (artikel 28.3 h) [K1]. Spara därför mejl, datum och mottagarlista.

**Säkerhetsgrad:** hög för formen (aktivt och skriftligt). Medel för om den saknade raden var ett avtalsbrott, och låg för
vilken följd det i så fall får.

**Vad som talar emot**

- Leverantören var godkänd för närliggande AI-funktioner och kunden startade själv granskningen. Det kan hävdas att bara
  beskrivningen var ofullständig.
- Den saknade raden är inte självklart en personuppgiftsincident enligt artikel 4.12 [K1]. En jurist bör ändå bekräfta det,
  eftersom definitionen också omfattar obehörigt röjande.

**Textförslag på svenska**

> **Ämne: Rättelse av CortIQ:s lista över underbiträden**
>
> Hej!
>
> Vi har rättat listan över underbiträden i vårt personuppgiftsbiträdesavtal. En användning av Anthropic saknades.
>
> **Vad som saknades.** När du klickar på "Run analysis" i kortet Bot security analysis kan CortIQ låta Anthropic, PBC (USA)
> göra en AI-granskning av bottrafiken på din webbplats. Anthropic fanns redan i listan för AI-insikter, men
> botgranskningen nämndes inte. Den borde ha stått där innan funktionen användes. Vi beklagar det.
>
> **Vad som skickas.** Botarnas namn och user agent, länder, sidornas sökvägar utan frågesträng och antal besök. Vi skickar
> inte IP-adresser. En sökväg kan innehålla personuppgifter om din webbplats lägger sådana i adressen.
>
> **Lagring och överföring.** Uppgifterna behandlas i USA. Överföringen bygger på EU:s standardavtalsklausuler. Anthropic
> sparar normalt frågor och svar i upp till 30 dagar, och längre om det krävs för att upprätthålla användningsreglerna
> eller enligt lag. Modellen vi använder som standard kräver 30 dagars lagring.
>
> **Vad du kan göra.** Granskningen körs bara när du startar den. Om du inte vill att den används kan du låta bli att köra
> analysen. Du kan också invända genom att svara på det här mejlet senast den [datum, minst 14 dagar efter utskicket]. Då
> kontaktar vi dig om hur vi löser det. Kontrollera gärna om din integritetspolicy och ditt register över behandlingar
> behöver uppdateras.
>
> I samma version står att Resend, som skickar vår e-post, också kan skicka larm och en veckorapport till dig. De är
> avstängda tills du slår på dem.
>
> Avtalet, version 1.10 av den 24 december 2026: https://cortiq.se/dpa/
>
> Frågor? Svara på mejlet eller skriv till info@expandtalk.se.
>
> Expandtalk Corporation AB, CortIQ

**Textförslag på engelska**

> **Subject: Correction to CortIQ's list of sub-processors**
>
> Hello,
>
> We have corrected the list of sub-processors in our Data Processing Agreement. One use of Anthropic was missing.
>
> **What was missing.** When you click "Run analysis" on the Bot security analysis card, CortIQ can have Anthropic, PBC
> (USA) run an AI review of the bot traffic on your website. Anthropic was already listed for AI insights, but the bot
> review was not mentioned. It should have been listed before the feature was used. We are sorry about that.
>
> **What is sent.** The bots' names and user agents, countries, page paths without query strings, and visit counts. We do
> not send IP addresses. A page path can contain personal data if your website puts such data in its addresses.
>
> **Storage and transfer.** The data is processed in the USA under the EU Standard Contractual Clauses. Anthropic normally
> keeps prompts and outputs for up to 30 days, and longer where needed to enforce its usage policy or required by law. The
> model we use by default requires 30-day retention.
>
> **What you can do.** The review runs only when you start it. If you do not want it used, do not run the analysis. You can
> also object by replying to this email by [date, at least 14 days after sending]. We will then contact you to find a
> solution. Please check whether your privacy policy and your record of processing need an update.
>
> The same version states that Resend, which sends our email, can also send you alerts and a weekly report. Both are off
> until you turn them on.
>
> The agreement, version 1.10 of 24 December 2026: https://cortiq.se/dpa/
>
> Questions? Reply to this email or write to info@expandtalk.se.
>
> Expandtalk Corporation AB, CortIQ

**Kontrollera före utskick:** att mejlets beskrivning gäller även äldre versioner av funktionen. Jag har bara läst dagens
kod. Om äldre versioner skickade andra uppgifter ska mejlet säga det. Skicka inget utan ägarens uttryckliga ja.

**Till mänsklig jurist:** om bristen är ett avtalsbrott, om den kräver något mer än information, och om mejlet är lämpligt
formulerat med hänsyn till ansvar.

---

## Del B – L14, L15 och L16

**Krock i numreringen.** Här avses L14–L16 i `2026-12-12-context-privacy-risk-design.md`, avsnitt 8. Samma nummer i
`2026-12-04-privacy-policy-builder-design.md` gäller genererade policytexter, ansvar för dem och språkversioner. De frågorna
är **inte** besvarade här. Risken är att "L15 är besvarad" häver fel spärr. Döp om den ena serien, till exempel till CR-L14
till CR-L16, innan frågorna skickas till jurist.

### L14. Får ett obekräftat förslag visas som "very high", och hur ska det formuleras?

**Kort svar:** Jag har inte funnit något uttryckligt förbud mot att visa det för den inloggade ägaren. Det går att försvara
om texten först säger att det är ett ordbaserat förslag. Dagens rad börjar med "Very high – check first" i rött och lägger
osäkerheten sist. Den ordningen bör vändas. Obekräftade förslag ska aldrig synas i delade rapporter.

**Grund**

- Artikel 9.1 är bred. EU-domstolen har slagit fast att uppgifter som *indirekt* avslöjar en känslig uppgift omfattas
  (C-184/20, punkt 123–128) [K6], och att besök på vissa webbplatser *i vissa fall* kan avslöja sådant (C-252/21,
  punkt 72–73) [K7]. Om slutsatsen är korrekt saknar betydelse (punkt 69). C-21/23, punkt 83 och 90, bekräftar den breda
  tolkningen för hälsouppgifter vid näthandel [K8]. Det finns alltså sakliga skäl att varna.
- Samma domar kräver en prövning av om uppgifterna faktiskt gör det möjligt att avslöja något (C-252/21, punkt 68 och 72).
  En ordträff visar inte det. Texten får därför inte låta som en slutsats om sidan.
- Marknadsföringslagen förbjuder vilseledande framställningar i marknadsföring (10 §) [K9]. En inloggad rapport är inte
  självklart marknadsföring, men en överdriven larmnivå som används för att sälja kan bli det.

**Säkerhetsgrad:** medel.

**Vad som talar emot**

- "Very high" kan uppfattas som ett besked om lagbrott, även med förklaring.
- Ett för mjukt besked kan i stället göra att ägaren missar en verklig risk.

**Gör nu (förslag, inga befintliga filer är ändrade)**

- Rubrikrad: *"Possible sensitive page – please review. If you confirm it, this counts as Very high."*
- Visa inte raden i rött förrän ägaren har bekräftat sidan.
- Behåll `UNCONFIRMED_NOTE`. Den säger rätt saker: bara en ordträff, inget besked om sidans ämne, nivån förutsätter att
  träffen stämmer.
- Behåll förbudet mot känslighetsaxeln i den publika rapporten.

**Till mänsklig jurist:** om nivånamnet får visas före bekräftelse, och vad CortIQ:s ansvar blir vid falska träffar och
missade sidor.

### L15. Hur säger man att samtycke enligt artikel 6 inte är uttryckligt samtycke enligt artikel 9.2 a?

**Kort svar:** Säg inte att samtycket är ogiltigt. Säg att nivån står kvar eftersom testet inte kan avgöra om valet i
bannern uppfyller kraven på uttryckligt samtycke eller om ett annat undantag gäller. Det gör `ACCEPT_STATE_NOTE` i dag.
Texten bör kompletteras med vad ägaren ska göra.

**Grund**

- Artikel 9.2 a kräver uttryckligt samtycke för ett eller flera angivna ändamål. Medlemsstater kan också bestämma att
  förbudet inte får hävas genom samtycke. Artikel 9.2 har dessutom fler undantag [K1].
- Undantagen ska tolkas strikt (C-252/21, punkt 76). Domstolen nämner användarens uttryckliga samtycke när uppgifter om
  besök på sådana sidor delas med vissa tredje parter (punkt 78) [K7].
- C-21/23, punkt 93: uttryckligt samtycke förutsätter att behandlingens särdrag och ändamål har presenterats korrekt,
  fullständigt och lättbegripligt [K8].
- EDPB: "explicit" gäller *hur* samtycket uttrycks. En ja/nej-ruta på webben kan räcka om texten tydligt anger samtycket
  (riktlinjer 05/2020, punkt 93–96) [K10]. Ett banner-ja kan alltså i vissa fall uppfylla båda artiklarna.
- C-40/17, punkt 102: det är webbplatsens operatör som ska inhämta samtycket före insamling och överföring via ett
  inbäddat verktyg. Målet gällde det tidigare dataskyddsdirektivet [K11].
- IMY:s beslut IMY-2022-3270 av den 29 augusti 2024 gällde uppgifter om köp av känsliga produkter som gick till Meta när
  kunden *hade* accepterat marknadsföringskakor. IMY beslutade om sanktionsavgift på 37 miljoner kronor enligt
  artikel 32.1 [K12]. Beslutet visar att ett ja i bannern inte avslutar riskbedömningen. Det är **inte** ett avgörande om
  att samtycket brast enligt artikel 9.2 a.

**Säkerhetsgrad:** hög för skillnaden mellan artiklarna. Medel för hur kundtexten bäst formuleras.

**Vad som talar emot**

- Formuleringen "consent under art. 6 is not the explicit consent of art. 9(2)(a)" i specen och i kommentaren i `risk.ts` är
  för kategorisk. Samma handling kan uppfylla båda om den utformas så.
- Texten nämner bara användarens val. Kravet på information och ändamål framgår inte.

**Gör nu**

- Föreslagen text: *"Seen after the test browser accepted all categories. CortIQ does not lower the level after acceptance.
  Data that can reveal a special category needs an exception in GDPR art. 9(2), such as explicit consent for that specific
  purpose. A general banner choice may or may not meet that. The test cannot tell. Check with whoever is responsible for
  data protection what your site relies on, or stop the page address from being sent."*
- Rätta frågan till juristen: "Hur förklarar vi att ett bannerval inte *automatiskt* är uttryckligt samtycke?"

**Till mänsklig jurist:** den slutliga texten, och om svensk rätt har särskilda begränsningar för samtycke till känsliga
uppgifter i någon av de aktuella branscherna. Det har jag inte utrett.

### L16 a. Kräver ett nätverksanrop utan lagring eller åtkomst på enheten samtycke?

**Kort svar:** Inte enligt 9 kap. 28 § LEK, om det verkligen inte sker någon lagring eller hämtning på enheten. Men EDPB
tolkar "åtkomst" brett, så anrop som ett skript eller en pixel får webbläsaren att skicka kan omfattas. Oavsett svaret måste
personuppgifter i anropet ha rättslig grund enligt artikel 6 GDPR, och vid känsliga uppgifter även ett undantag enligt
artikel 9.2.

**Grund**

- 9 kap. 28 § LEK gäller uppgifter som lagras i eller hämtas från terminalutrustning. Två undantag finns: överföring av ett
  elektroniskt meddelande och en tjänst som användaren uttryckligen har begärt. Samtycke har samma innebörd som i GDPR
  (1 kap. 8 §) [K13]. Bestämmelsen genomför artikel 5.3 i direktiv 2002/58/EG [K14].
- C-673/17, punkt 68–71: skyddet gäller all information på enheten, även sådan som inte är personuppgifter [K15].
- EDPB:s riktlinjer 2/2023 (version 2.0, 7 oktober 2024) [K16]:
  - punkt 33–34: JavaScript som instruerar webbläsaren att skicka information är åtkomst, även om någon annan tar emot den,
  - punkt 47–51: spårningspixlar och spårningslänkar kan omfattas,
  - punkt 54–55: även IP-adressen kan omfattas när den kommer från användarens utrustning,
  - punkt 40 och 56: att artikeln är tillämplig betyder inte alltid att samtycke krävs. Undantagen ska prövas.
- PTS beskriver att det är själva lagringen eller hämtningen som omfattas, oavsett om tekniken är en kaka
  (underrättelse dnr 22-11376, 26 juni 2023) [K17]. Den tar inte ställning till anrop utan sådan åtkomst.
- C-40/17: webbplatsens operatör kan vara gemensamt ansvarig för insamling och överföring via ett inbäddat verktyg
  (punkt 99–101) [K11].
- PTS har tillsyn över LEK, IMY över GDPR [K12]. Uppsåtligt eller oaktsamt brott mot 9 kap. 28 § kan ge böter, men inte vid
  ringa fall (13 kap. 2 §). Överträdelsen finns inte i listan över sanktionsavgifter i 12 kap. 1 § [K13].

| Situation | 9 kap. 28 § LEK | GDPR |
|---|---|---|
| Servern skickar data, webbläsaren gör inget extra | Normalt inte tillämplig på överföringen | Artikel 6, vid behov 9.2 |
| Webbläsaren hämtar en fil från en tredje part | Oklart. EDPB:s breda läsning kan omfatta det, undantag prövas | Artikel 6 för bland annat IP-adress |
| Skript eller pixel skickar sidadress, titel eller id | Sannolikt tillämplig enligt EDPB | Artikel 6, vid behov 9.2 |

**Säkerhetsgrad:** medel. EDPB:s riktlinjer är vägledande, inte bindande lag.

**Vad som talar emot**

- Lagtexten talar om att uppgifter "hämtas från" utrustningen. En snävare läsning, där adressen till den visade sidan inte
  är "lagrad" på enheten, går att argumentera för.
- Reglerna kan ändras. Förslaget 2025/0360(COD) om digital omnibus rör bland annat artikel 5.3. Europaparlamentets
  procedurregister angav i dag "Awaiting committee decision" [K18]. Enligt en branschkälla enades rådet om sin ståndpunkt i
  oktober 2026 [K19]. Det är ett förslag, inte gällande rätt.

**Gör nu**

- Låt verktyget fortsätta att varken påstå att samtycke krävs eller att det inte behövs.
- Ändra `CLASS_TEXT.request_before_consent`. Meningen "Many such requests … need no consent" är en rättslig slutsats som går
  längre än källorna. Förslag: *"Some such requests may be exempt from the consent requirement, for example when they are
  strictly necessary for a service the visitor asked for."*

**Till mänsklig jurist:** hur PTS eller svensk domstol ser på anrop utan kaka, och om CortIQ kan luta sig mot en snävare
läsning. Jag har inte gjort någon fullständig genomgång av svensk praxis.

### L16 b. Risken med att publicera bedömningar om andras sajter

**Kort svar:** Risken är medelhög. En teknisk observation med datum och metod är lättare att försvara än en risknivå. Skicka
inte delade rapporter som säljargument och marknadsför inte verktyget för konkurrentanalys innan en jurist har svarat, för
varje land där det ska ske.

**Grund**

- Marknadsföringslagen gäller även framställningar om *någon annans* näringsverksamhet: felaktiga eller vilseledande
  påståenden är förbjudna (10 §). Marknadsföring ska följa god marknadsföringssed (5 §). Direkt eller indirekt utpekande av
  en annan näringsidkare i reklam har egna villkor, bland annat att jämförelsen inte är vilseledande och är
  kontrollerbar (18 §) [K9].
- Testet ser inte sajtens rättsliga grund eller avtal. Det säger rapporten själv i `RISK_DISCLAIMER`. En friskrivning tar
  däremot inte bort effekten av en felaktig eller vilseledande rubrik.

**Säkerhetsgrad:** medel för svensk marknadsrätt. Låg för andra länder: utländsk rätt är inte kontrollerad.

**Vad som talar emot**

- Rapporten bygger på reproducerbara observationer av öppna webbsidor, saknar känslighetsaxeln och delas av användaren.
- Integritetspolicyn anger att Tracking Check i dag bara används av det egna teamet. Risken växer först när det öppnas.

**Gör nu**

- Visa mätdatum, metod och observation före nivån i varje delad rapport.
- Ha en väg för berörda sajtägare att begära rättelse eller borttagning.
- Sidan för delade rapporter sätter i dag `noindex, nofollow` med skript. Överväg att även skicka det som HTTP-huvud.
- Se över raden "Works on any website" på landningssidan. Den är inte fel, men får inte utvecklas till löfte om
  konkurrentanalys.

**Till mänsklig jurist:** marknadsrätt och ansvar för uppgifter om företag i varje målmarknad, och villkor för den som delar
en rapport.

### Bör spärren `privacy_risk_test_sites` ligga kvar?

**Ja. Den ska ligga kvar.** Den här filen får inte användas som ensam grund för att häva den. Skälen är:

1. L14, L15 och L16 har inte besvarats av en mänsklig jurist. Det är det villkor som spärren själv anger.
2. **Villkoren säger emot funktionen.** Avsnitt 5 förbjuder kunden att använda tjänsten för att "collect special categories
   of personal data". Kunden kan samtidigt ange en branschinställning som markerar hela sajten som känslig. En kund som
   fyller i den kan därmed själv dokumentera en möjlig överträdelse av villkoren, om CortIQ mäter på sidorna.
3. **CortIQ får ny kunskap.** CortIQ sparar själv sidadresser åt kunden. När kunden bekräftar en sida som känslig kan samma
   resonemang gälla CortIQ:s egen mätning. DPA avsnitt 2 nämner inte särskilda kategorier. Biträdet ska genast informera
   kunden om en instruktion bedöms strida mot GDPR (artikel 28.3 sista stycket, DPA 3.9) [K1]. Kundens behov av en
   konsekvensbedömning kan också påverkas: artikel 35.3 b nämner behandling av känsliga uppgifter i stor omfattning.

Punkt 2 och 3 finns inte med i L14–L16. Lägg till dem som egna frågor till juristen. L16 b gäller främst den publika
rapporten, som inte skyddas av den här spärren.

---

## Avvikelser som hittades i befintliga texter (inte ändrade)

| Var | Avvikelse | Förslag |
|---|---|---|
| `DPA.md` avsnitt 2 och 5, samma text i `src/content/dpa.ts` | Säger att saltet byts varje UTC-dygn och raderas när UTC-dygnet är slut, med ett jobb varje timme. Sedan migreringen `20261231200014` följer det sajtens lokala dygn, och jobbet är schemalagt var 15:e minut. UTC stämmer bara för sajter med tidszonen UTC | "the site's local day (its report time zone)". Ta bort "hourly" |
| `src/content/privacy.ts` och `privacy-sv.ts`, rad 182, 186 och 331 | Samma fel: dygnet och raderingen anges i UTC | Samma rättelse. Tidsgränsen 25 timmar behöver räknas om |
| `DPA.md` 6.1 och `privacy.ts`, Anthropic | Säger att inga besöksidentifierare eller e-postadresser skickas. Botgranskningen tar bara bort frågesträngen ur sökvägen (`pathOf` i `bot-threat.ts`). Jag fann ingen maskering av id eller e-post i sökvägen där eller i `server-hit` | Maskera sökvägar före anropet, eller skriv att sökvägar kan innehålla personuppgifter. TIA:n medger redan det |
| `DPA.md`, ändringsnotis 1.10 | Motiveringen till "not material" täcker bara e-posten | Se A2 |
| `TIA-2026-10-14.md` avsnitt 2 och 3 | Saknar larm och veckorapport, botgranskning och krav på 30 dagars lagring | Uppdatera |
| Villkoren avsnitt 5 och branschinställningen | Motstridiga, se ovan | Fråga till jurist |
| `owner-copy.ts`, `EVENT_NOTE` | Granskningsnotisen av den 13 december säger att alla fem ändringar är införda. Den godkända texten sade "CortIQ does not store the event name". Koden säger "This section does not show the event name" | Avgör vilken text som är sann och rätta notisen eller koden |
| `owner-copy.ts`, inledande kommentar | Nämner L14 och L15 men inte L16 som villkor för spärren | Lägg till L16 |
| Specen avsnitt 8 (L15) och kommentaren i `risk.ts` | För kategorisk om artikel 6 och 9.2 a | Se L15 |
| `risk.ts`, `request_before_consent` | "Many such requests … need no consent" är en rättslig slutsats | Se L16 a |

Specens beskrivning av C-252/21 och C-184/20 i avsnitt 1 stämmer i sak med domarna. Två nyanser: domstolen skrev
"may, in certain cases" i C-252/21, punkt 72, och domslutet i C-184/20 gäller sexuell läggning.

## Samlad lista till mänsklig jurist

1. Utlöser en ändrad roll för ett listat underbiträde varsel enligt DPA 6.2, och kan regeln göras snävare?
2. Var den saknade raden om botgranskningen ett avtalsbrott, eller mer än så, och räcker mejlet?
3. Får "Very high" visas före ägarens bekräftelse (L14)?
4. Slutlig text om uttryckligt samtycke (L15).
5. Anrop utan lagring eller åtkomst enligt LEK, och hur textens försiktighet ska formuleras (L16 a).
6. Delade rapporter om andras sajter, per marknad (L16 b).
7. Villkorens förbud mot känsliga uppgifter i förhållande till branschinställningen och CortIQ:s egen mätning (ny).

## Källor

Alla källor nedan hämtades och lästes i de delar som anges den 24 december 2026. EU-texter hämtades från
Publikationsbyrån (Cellar) med CELEX-nummer, främst på engelska. Länkarna till EUR-Lex är till för läsaren; själva
EUR-Lex-sidorna öppnades inte.

- **[K1]** GDPR, förordning (EU) 2016/679, artikel 4.12, 9, 13.1 e, 28, 30.1 d och 35. CELEX 32016R0679.
  <https://eur-lex.europa.eu/legal-content/SV/TXT/?uri=CELEX:32016R0679>
- **[K2]** Kommissionens genomförandebeslut (EU) 2021/915, klausul 7.7. CELEX 32021D0915.
  <https://eur-lex.europa.eu/legal-content/SV/TXT/?uri=CELEX:32021D0915>
- **[K3]** EDPB, riktlinjer 07/2020 om personuppgiftsansvarig och biträde, version 2.1, punkt 128 och 152–158.
  <https://www.edpb.europa.eu/system/files/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf>
- **[K4]** EDPB, yttrande 22/2024, punkt 27–30.
  <https://www.edpb.europa.eu/system/files/2024-10/edpb_opinion_202422_relianceonprocessors-sub-processors_en.pdf>
- **[K5]** Lagen (1915:218) om avtal, 36 §. <https://data.riksdagen.se/dokument/sfs-1915-218.text>
- **[K6]** EU-domstolen, C-184/20, 1 augusti 2022, punkt 117–128. CELEX 62020CJ0184.
  <https://eur-lex.europa.eu/legal-content/SV/TXT/?uri=CELEX:62020CJ0184>
- **[K7]** EU-domstolen, C-252/21, 4 juli 2023, punkt 64–89. CELEX 62021CJ0252.
  <https://eur-lex.europa.eu/legal-content/SV/TXT/?uri=CELEX:62021CJ0252>
- **[K8]** EU-domstolen, C-21/23, 4 oktober 2024, punkt 74–94. CELEX 62023CJ0021.
  <https://eur-lex.europa.eu/legal-content/SV/TXT/?uri=CELEX:62023CJ0021>
- **[K9]** Marknadsföringslagen (2008:486), 5, 6, 8, 10 och 18 §§, ändrad till och med SFS 2022:656 enligt källan.
  <https://data.riksdagen.se/dokument/sfs-2008-486.text>
- **[K10]** EDPB, riktlinjer 05/2020 om samtycke, version 1.1, punkt 91–99. Läst i den kopia som Rumäniens
  dataskyddsmyndighet publicerar, eftersom den provade PDF-länken hos EDPB gav felkod 404.
  <https://www.dataprotection.ro/servlet/ViewDocument?id=2491>
- **[K11]** EU-domstolen, C-40/17, punkt 89–106. CELEX 62017CJ0040.
  <https://eur-lex.europa.eu/legal-content/SV/TXT/?uri=CELEX:62017CJ0040>
- **[K12]** IMY, beslut IMY-2022-3270, 29 augusti 2024. Avsnitten om behörighet, känsliga uppgifter och sanktionsavgift.
  <https://imy.se/globalassets/dokument/beslut/2024/beslut-tillsyn-apoteket-ab.pdf>
- **[K13]** LEK (2022:482), 1 kap. 8 §, 9 kap. 28 §, 12 kap. 1 § och 13 kap. 2 §, ändrad till och med SFS 2026:2171 enligt
  källan. <https://data.riksdagen.se/dokument/sfs-2022-482.text>
- **[K14]** Direktiv 2002/58/EG, konsoliderat 19 december 2009, artikel 5.3. CELEX 02002L0058-20091219.
  <https://eur-lex.europa.eu/legal-content/SV/TXT/?uri=CELEX:02002L0058-20091219>
- **[K15]** EU-domstolen, C-673/17, punkt 68–71. CELEX 62017CJ0673.
  <https://eur-lex.europa.eu/legal-content/SV/TXT/?uri=CELEX:62017CJ0673>
- **[K16]** EDPB, riktlinjer 2/2023 om artikel 5.3, version 2.0.
  <https://www.edpb.europa.eu/system/files/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf>
- **[K17]** PTS, underrättelse dnr 22-11376, 26 juni 2023, bakgrundsavsnittet.
  <https://pts.se/contentassets/7b02c828f0984bfba1d1614dc666ab1a/underrattelse-folkhalsomyndigheten-kaktillsyn.pdf>
- **[K18]** Europaparlamentets procedurregister, 2025/0360(COD).
  <https://oeil.secure.europarl.europa.eu/oeil/en/procedure-file?reference=2025/0360(COD)>
- **[K19]** IAPP, 22 oktober 2026 (andrahandskälla).
  <https://iapp.org/news/a/eu-member-states-finalize-digital-omnibus-negotiating-stance>

## Inte kontrollerat

- Leverantörernas undertecknade avtal och villkor (Anthropic och Resend), och uppgiften om 30 dagars lagring.
- Om det finns externa kunder i dag, och vilka uppgifter äldre versioner av botgranskningen skickade.
- Om IMY-beslutet i [K12] har överklagats eller ändrats.
- Rådets egen text till ståndpunkten om digital omnibus. Rådets webbplats svarade med felkod 403.
- Svensk praxis om ensidiga avtalsändringar, oklara standardvillkor och 9 kap. 28 § LEK.
- Utländsk rätt.
