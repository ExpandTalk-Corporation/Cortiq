import type { ContentPageData } from './types';

// Swedish version of the privacy policy in privacy.ts. Same structure and section numbers;
// change both in the same commit. tests/foundation/privacy-policy.test.mjs keeps the sections aligned.
export const PRIVACY_SV_UPDATED = '2 januari 2027';

export const PRIVACY_SV: ContentPageData = {
  path: '/privacy/sv/',
  breadcrumb: [{ label: 'Integritetspolicy', path: '/privacy/sv/' }],
  lang: 'sv',
  cta: false,
  eyebrow: 'Integritet',
  status: `Senast uppdaterad ${PRIVACY_SV_UPDATED}`,
  h1: 'Integritetspolicy',
  lead: 'Så hanterar Expandtalk Corporation AB personuppgifter i CortIQ: på cortiq.se, i ditt CortIQ-konto och på webbplatser som använder CortIQ. [Read in English](/privacy/).',
  sections: [
    {
      id: 'summary',
      heading: '1. Sammanfattning',
      blocks: [
        {
          type: 'list',
          items: [
            '**Två roller.** För cortiq.se och CortIQ-konton är vi personuppgiftsansvariga. För uppgifter som samlas in på våra kunders webbplatser är vi personuppgiftsbiträde, och webbplatsens ägare är personuppgiftsansvarig (avsnitt 2).',
            '**Besöksanalys kräver samtycke.** På kunders webbplatser och på cortiq.se väntar CortIQ:s spårningsskript på samtycke till statistik. Annonsfunktioner kräver dessutom samtycke till marknadsföring (avsnitt 6.4 och 6.5).',
            '**Viss mätning lagrar inget på din enhet.** Mätning av botar på servern, serverloggar och, om webbplatsens ägare slår på det, aggregerade sidräkningar lagrar inget på din enhet (avsnitt 6.1–6.3).',
            '**Lagras i EU.** Vår databas körs hos AWS i Stockholm. Vissa leverantörer är amerikanska bolag; avsnitt 10 anger grunden för överföring för var och en.',
            '**Vi säljer inte personuppgifter, vi bygger inga annonsprofiler och vi fattar inga automatiserade beslut** med rättsliga eller liknande betydande följder (avsnitt 8 och 14).',
          ],
        },
      ],
    },
    {
      id: 'who-we-are',
      heading: '2. Vilka vi är och vår roll',
      blocks: [
        { type: 'p', text: 'CortIQ tillhandahålls av **Expandtalk Corporation AB**, organisationsnummer 559358-8824, momsregistreringsnummer SE559358882401, Parmmätaregatan 4B, 417 04 Göteborg. E-post: info@expandtalk.se.' },
        {
          type: 'table',
          head: ['Du är', 'Vår roll', 'Vart du vänder dig'],
          rows: [
            ['Besökare på cortiq.se', 'Personuppgiftsansvarig', 'info@expandtalk.se'],
            ['Kontoinnehavare i CortIQ, inklusive API, MCP-server och Tracking Check', 'Personuppgiftsansvarig', 'info@expandtalk.se'],
            ['Någon som mejlar oss eller skickar kontaktformuläret för företag', 'Personuppgiftsansvarig', 'info@expandtalk.se'],
            ['Besökare på en webbplats som använder CortIQ', 'Personuppgiftsbiträde åt webbplatsens ägare, enligt vårt [personuppgiftsbiträdesavtal](/dpa/)', 'Webbplatsens ägare. Om du kontaktar oss i stället skickar vi din begäran vidare och hjälper ägaren att svara.'],
          ],
        },
        { type: 'p', text: 'Vi har bedömt att vi för närvarande inte är skyldiga att utse ett dataskyddsombud (artikel 37 i dataskyddsförordningen), och vi gör om bedömningen när tjänsten växer. Skicka frågor om personuppgifter till info@expandtalk.se.' },
      ],
    },
    {
      id: 'cortiq-se',
      heading: '3. Besökare på cortiq.se',
      blocks: [
        { type: 'p', text: 'Webbplatsen cortiq.se laddar inte Google Analytics, annonspixlar eller andra spårningsskript från tredje part. Typsnitten levereras från cortiq.se.' },
        {
          type: 'table',
          head: ['Vad', 'Uppgifter', 'Ändamål', 'Rättslig grund', 'Lagringstid'],
          rows: [
            ['Leverera webbplatsen', 'IP-adress, User-Agent, begärd fil och tid, i webbhotellets åtkomstlogg', 'Leverera sidor och filer, skydda webbplatsen', 'Berättigat intresse (artikel 6.1 f i dataskyddsförordningen) av att driva och skydda webbplatsen', 'Webbhotellets egen lagringstid för loggar (avsnitt 11)'],
            ['Ditt samtyckesval', 'Själva valet, i din webbläsare (avsnitt 15). När du väljer sparas en registrering av samtycket: valet, en sessionsidentifierare, IP-adressen med värddelen borttagen, User-Agent, tid, policyversion, bannerspråk och land', 'Komma ihåg ditt val och kunna visa det', 'Berättigat intresse (artikel 6.1 f) av att kunna visa samtycke (artikel 7.1)', 'I webbläsaren: 12 månader efter att du godkänt, 6 månader efter att du valt endast nödvändiga. Registreringar av samtycke: 2 år'],
            ['Statistik, bara efter att du godkänt statistik i vår banner', 'CortIQ:s spårningsskript i cookiefritt läge: visade sidor, hänvisande sida, klick, scrolldjup, formulärinteraktioner (inte fältinnehåll), enhetstyp, webbläsare, land och en sessionsidentifierare i sessionStorage. Inloggning, dashboard och Tracking Check mäts inte.', 'Förstå hur cortiq.se används och förbättra webbplatsen', 'Samtycke (artikel 6.1 a)', 'Lagringstiden som är inställd för cortiq.se i CortIQ (365 dagar)'],
          ],
        },
        { type: 'p', text: 'Du kan ändra ditt val när som helst med knappen ”Cookie settings” på sidan. Om du drar tillbaka samtycket stoppas statistiken och sessionsidentifieraren raderas. Det påverkar inte behandling som skett innan.' },
      ],
    },
    {
      id: 'account',
      heading: '4. Kontoinnehavare i CortIQ',
      blocks: [
        {
          type: 'table',
          head: ['Vad', 'Uppgifter', 'Ändamål', 'Rättslig grund', 'Lagringstid'],
          rows: [
            ['Konto', 'E-postadress, lösenord (lagras bara som hash hos vår leverantör Supabase), namn om du anger det, vilken version av villkoren du godkänt och när', 'Skapa och driva ditt konto, logga in dig, kontakta dig om tjänsten', 'Avtal (artikel 6.1 b) eller berättigat intresse (artikel 6.1 f) när du agerar för ett företag', 'Så länge kontot finns; raderas inom 30 dagar efter att du avslutat det, om inte lag kräver att vi sparar uppgifterna längre'],
            ['Webbplatser, inställningar och integrationer', 'Webbplatsadresser, inställningar, mål, larm, sparade rapporter, körningar av AI-insikter och åtkomsttoken för tjänster du kopplar in', 'Tillhandahålla funktionerna du använder', 'Avtal (artikel 6.1 b)', 'Tills du raderar objektet eller webbplatsen; när en webbplats raderas försvinner alla dess uppgifter direkt'],
            ['E-post om tjänsten', 'Din e-postadress; vid stora rapportexporter en nedladdningslänk som slutar gälla efter en timme', 'Skicka exporter, larm och meddelanden om tjänsten', 'Avtal (artikel 6.1 b)', 'Sparas inte utöver leveransloggen hos vår e-postleverantör'],
            ['Anrop till API och MCP', 'API-nyckel, endpoint, metod, statuskod, svarstid och User-Agent. IP-adressen lagras inte.', 'Skydda tjänsten och begränsa antalet anrop', 'Berättigat intresse (artikel 6.1 f)', 'User-Agent (och IP-adresser loggade före den 8 december 2026) raderas efter 90 dagar; resten raderas med API-nyckeln'],
            ['Verktygsanrop via MCP', 'API-nyckel, webbplats, verktyg, behörighet, utfall (till exempel nekat eller begränsat), kostnadsenheter, tidsåtgång, antal rader och byte som returnerades samt tidpunkt. Inte själva svaren.', 'Granska agenters åtkomst, upprätthålla behörigheter och gränser, visa dig de senaste anropen', 'Berättigat intresse (artikel 6.1 f)', '400 dagar. Raderas API-nyckeln tas kopplingen till nyckeln bort, inte loggraden; raderas webbplatsen raderas dess rader'],
            ['Tracking Check', 'Adresserna du kontrollerar (sökvägar utan frågesträng), policyinställningar, resultat, scheman och delningslänkar. Kvoter räknas per konto, inte per IP-adress.', 'Göra kontrollerna du begär och visa resultaten', 'Avtal (artikel 6.1 b)', 'Detaljerade observationer 90 dagar; körningar, fynd och scheman tills du raderar dem eller kontot. Delningslänkar slutar gälla efter högst 90 dagar.'],
          ],
        },
        { type: 'p', text: '**Uppgifter som krävs.** E-postadress, lösenord och godkännande av villkoren krävs för att skapa ett konto; utan dem kan vi inte ge dig ett. Namn är frivilligt.' },
        { type: 'p', text: '**Betalning.** CortIQ är gratis under betan, och vi samlar inte in några betaluppgifter. Vi uppdaterar policyn innan betalda planer införs.' },
        { type: 'p', text: 'Vi använder uppgifterna för att tillhandahålla tjänsten. Vi använder dem inte för annonsering och säljer dem inte.' },
      ],
    },
    {
      id: 'contact',
      heading: '5. När du kontaktar oss',
      blocks: [
        {
          type: 'table',
          head: ['Vad', 'Uppgifter', 'Ändamål', 'Rättslig grund', 'Lagringstid'],
          rows: [
            ['Mejl till oss', 'Ditt namn, din e-postadress och det du skriver', 'Svara dig och hantera ärendet', 'Berättigat intresse (artikel 6.1 f) av att svara; avtal (artikel 6.1 b) när det gäller ditt konto', 'Högst 2 år efter att ärendet avslutats'],
            ['Kontaktformuläret för företag på prissidan', 'Namn, e-postadress, företag, telefonnummer och meddelande', 'Svara på förfrågan och diskutera ett avtal', 'Berättigat intresse (artikel 6.1 f) av att besvara förfrågningar från företag', '12 månader efter din senaste kontakt med oss'],
            ['Begäran om att utöva dina rättigheter', 'Dina kontaktuppgifter, begäran och hur den hanterades', 'Hantera begäran och kunna visa att vi gjort det', 'Rättslig förpliktelse (artikel 6.1 c, artiklarna 12–22) att hantera begäran; berättigat intresse (artikel 6.1 f) av att kunna visa hur vi hanterade den', '1 år efter att begäran är klar, och senast 3 år efter att den kom in'],
          ],
        },
        { type: 'p', text: 'Vi skickar inga nyhetsbrev eller marknadsföringsmejl.' },
      ],
    },
    {
      id: 'customer-sites',
      heading: '6. Besökare på webbplatser som använder CortIQ',
      blocks: [
        { type: 'p', text: 'Webbplatsens ägare bestämmer om och hur CortIQ används där och är personuppgiftsansvarig. Vi behandlar uppgifterna för ägarens räkning, enligt vårt personuppgiftsbiträdesavtal. Ägaren bestämmer den rättsliga grunden och ska informera dig; det här avsnittet beskriver vad CortIQ kan göra, så att du ser det på ett ställe. Kontakta webbplatsens ägare för att utöva dina rättigheter.' },
        {
          type: 'table',
          head: ['Behandling', 'När den sker', 'Lagras på din enhet', 'Vanlig rättslig grund (bestäms av webbplatsens ägare)'],
          rows: [
            ['6.1 Mätning av AI-agenter och botar på servern', 'Alltid, om webbplatsens ägare installerar en serveradapter', 'Inget', 'Berättigat intresse (artikel 6.1 f)'],
            ['6.2 Server- och edgeloggar', 'Om webbplatsens ägare kopplar in sina loggar eller Cloudflare', 'Inget', 'Berättigat intresse (artikel 6.1 f)'],
            ['6.3 Aggregerad mätning', 'Bara om webbplatsens ägare slår på den; stoppas vid nej eller Global Privacy Control', 'Inget', 'Berättigat intresse (artikel 6.1 f); frågan om ePrivacy är öppen'],
            ['6.4 Besöksanalys', 'Bara efter samtycke till statistik', 'En sessionsidentifierare i sessionStorage', 'Samtycke (artikel 6.1 a)'],
            ['6.5 Mätning för marknadsföring och annonser', 'Bara efter samtycke till marknadsföring, bara i fullt läge', 'Klick-id från annonser i sessionStorage', 'Samtycke (artikel 6.1 a)'],
          ],
        },
      ],
    },
    {
      id: 'server-side',
      heading: '6.1 Mätning av AI-agenter och botar på servern (inget lagras på enheten)',
      blocks: [
        { type: 'p', text: 'AI-crawlers och agenter mäts på webbplatsägarens egen server eller edge (till exempel en funktion i Next.js, Netlify eller Cloudflare, middleware i Node eller WordPress-tillägget), utifrån den HTTP-förfrågan som servern redan tar emot:' },
        {
          type: 'list',
          items: [
            'Förfrågningar vars User-Agent matchar en känd crawler eller bot, klassade som träning, agent eller citering',
            'Hämtningar av robots.txt och llms.txt',
            'Förfrågningar till en dold fällänk (honeypot) i den serverrenderade HTML-koden, som inte syns för mänskliga besökare och normalt bara följs av automatiserade klienter',
            'Vanliga förfrågningar från människor filtreras bort på webbplatsägarens server och skickas aldrig till CortIQ',
          ],
        },
        {
          type: 'list',
          items: [
            'Uppgifter per förfrågan: tidpunkt, sökväg, hänvisande sida, User-Agent och IP-adressen förkortad till /24 (IPv4) eller /48 (IPv6) på webbplatsägarens server innan den skickas. Den förkortade IP-adressen raderas efter 30 dagar.',
            'Inget lagras på eller läses från besökarens enhet.',
            'Används för att mäta crawlers och AI-agenter och skydda webbplatsen – inte för annonsering eller profilering av besökare.',
            'En förfrågan med signalen Global Privacy Control (`Sec-GPC: 1`) behandlas som en invändning och skickas inte till CortIQ.',
            'CortIQ-skriptets botkontroller i webbläsaren (botprob, fällänk, kanarielänk) är något annat: de läser enhetsegenskaper och körs därför bara efter samtycke till statistik (avsnitt 6.4).',
          ],
        },
        { type: 'p', text: '**Rättslig grund:** webbplatsens ägare bestämmer som personuppgiftsansvarig den rättsliga grunden – vanligen berättigat intresse (artikel 6.1 f i dataskyddsförordningen) av att förstå, hantera och skydda sig mot automatiserad trafik. Eftersom mätningen bara använder HTTP-förfrågan och varken lagrar eller läser information på besökarens enhet är vår bedömning att den inte omfattas av kravet på samtycke i artikel 5.3 i ePrivacydirektivet (9 kap. 28 § lagen (2022:482) om elektronisk kommunikation). Uppgifterna i förfrågan är ändå personuppgifter enligt dataskyddsförordningen, och du kan invända mot behandlingen (artikel 21). Detta är vår tolkning; tillsynsmyndigheter kan göra en annan bedömning.' },
      ],
    },
    {
      id: 'server-logs',
      heading: '6.2 Server- och edgeloggar (utan samtycke)',
      blocks: [
        { type: 'p', text: 'Varje HTTP-förfrågan ger en loggrad på webbservern och, om webbplatsens ägare har slagit på integrationen med Cloudflare, i Cloudflares edge. CortIQ behandlar loggarna för teknisk drift, säkerhet och klassning av botar. För förfrågningar som klassas som automatiserade (crawlers, AI-botar, scrapers, övervakning) lagrar CortIQ:' },
        {
          type: 'list',
          items: [
            'Tidpunkt för förfrågan',
            'HTTP-metod och sökväg utan frågesträng (till exempel GET /products/product-123)',
            'HTTP-statuskod (200, 404, 500)',
            'User-Agent (för att klassa crawlers och botar)',
            'Hänvisande sida',
            'Land, härlett från IP-adressen',
            'IP-adress, förkortad till /24 (IPv4) eller /48 (IPv6) innan CortIQ lagrar den; hela IP-adressen lagras inte',
            'Förfrågans identifierare (till exempel Cloudflare Ray ID) och laddningstid',
          ],
        },
        { type: 'p', text: 'För förfrågningar som ser mänskliga ut eller inte kan klassas sparar CortIQ bara en anonym räkning: tidpunkt, metod, statuskod, land och om det var en filförfrågan. Ingen User-Agent, hänvisande sida, IP-nät, identifierare eller adress lagras för dem.' },
        { type: 'p', text: 'Loggbehandlingen lagrar inget på besökarens enhet. Loggdata används för att driva tjänsten, upptäcka fel och attacker och klassa crawlers och AI-botar (som oftast inte kör JavaScript och bara syns i loggar). Den används inte för att bygga besökarprofiler och delas inte med annonsmottagare.' },
        { type: 'p', text: '**Rättslig grund (vår bedömning):** berättigat intresse (artikel 6.1 f) av att driva och skydda tjänsten. Serverloggning innebär inte att information lagras på eller läses från besökarens enhet.' },
      ],
    },
    {
      id: 'aggregate',
      heading: '6.3 Aggregerad mätning (frivillig, väljs av webbplatsens ägare)',
      blocks: [
        { type: 'p', text: 'Webbplatsens ägare kan slå på aggregerad mätning för sin webbplats. Den är avstängd från början. När den är på räknar ett litet skript sidvisningar utan att vänta på ett samtyckesval. Skriptet skriver inget till din enhet (inga cookies, localStorage eller sessionStorage), sätter ingen identifierare och läser inga signaler för enhetsfingeravtryck.' },
        { type: 'p', text: '**Det här skickas till CortIQ:** för varje sidvisning sidans adress utan frågesträng, hänvisande sida, UTM-värden (källa, medium, kampanj) och hur länge sidan var i förgrunden. När du skickar ett formulär som webbplatsens ägare har gjort till ett mål skickas även målet. Som vid alla webbförfrågningar skickar din webbläsare också din IP-adress och webbläsarens User-Agent.' },
        {
          type: 'list',
          items: [
            'IP-adressen och User-Agent slås ihop till en envägshash med ett slumpvärde som byts varje dygn. CortIQ lagrar eller loggar inte IP-adressen eller User-Agent. Bara enhetstypen (dator, mobil eller surfplatta) sparas.',
            'Hänvisande sida kortas till domänen. Förfrågningar från kända botar och automatiserade webbläsare kastas.',
            'Delar av sidadressen, UTM-värden och formulärnamn som ser ut som en e-postadress, ett långt nummer eller ett id byts ut (till exempel `/order/:id`) eller tas bort innan något räknas.',
            'Under innevarande dygn används hashen för att räkna besök (ett nytt besök börjar efter 30 minuters inaktivitet eller när du kommer från en ny hänvisande sida eller kampanj): ingångssida, hänvisande domän, UTM-värden, enhetstyp, uppnådda mål, antal sidvisningar och tid i förgrunden.',
            'När dygnet är slut i webbplatsens rapporttidszon raderas dygnets slumpvärde och besöksposterna, normalt inom en timme. Därefter kan hashen inte räknas fram igen eller kopplas mellan dygn.',
            'Bara dygnssummor sparas: sidvisningar per sida och land samt besök, besökare, engagemang och konverteringar per trafikkälla och enhetstyp. Landet härleds från IP-adressen när förfrågan går via CortIQ:s Cloudflare Worker (avsnitt 9); annars registreras inget land.',
          ],
        },
        { type: 'p', text: '**Det här görs inte:** inga cookies eller annan lagring på din enhet, ingen identifierare mellan dygn, ingen besökarprofil, inga klick, inget scrolldjup, inga värmekartor, ingen sessionsinspelning och inga klick-id från annonser.' },
        { type: 'p', text: '**Avläsning av ditt samtyckesval:** skriptet läser det samtyckesval som webbplatsens samtyckesverktyg har sparat, men bara för att upptäcka ett nej. Det känner igen CortIQ:s samtyckesbanner, Cookiebot och Google Consent Mode (`analytics_storage` uppdaterat till denied). Det läser också webbläsarens inställning för Global Privacy Control. Ett standardläge i Consent Mode som är denied, som webbplatser sätter innan du har valt, räknas inte som ett nej. Vissa samtyckesverktyg upprepar ett tidigare nej bara som ett sådant standardläge; skriptet upptäcker inte det nejet om verktyget inte också rapporterar det som en uppdatering.' },
        { type: 'p', text: '**Rättslig grund:** webbplatsens ägare bestämmer som personuppgiftsansvarig om aggregerad mätning ska användas och på vilken rättslig grund – vanligen berättigat intresse (artikel 6.1 f) av att veta hur webbplatsen används. Berättigat intresse kan inte användas av myndigheter när de fullgör sina uppgifter. Om kravet på samtycke i artikel 5.3 i ePrivacydirektivet (9 kap. 28 § lagen om elektronisk kommunikation) gäller är inte avgjort. Skriptet lagrar inget på din enhet, men det läser det sparade samtyckesvalet och får din webbläsare att skicka uppgifterna ovan. Europeiska dataskyddsstyrelsen (EDPB) räknar det som åtkomst till enheten när ett skript får webbläsaren att skicka uppgifter (riktlinjer 2/2023). Webbplatsens ägare gör den bedömningen.' },
        { type: 'p', text: '**Din rätt att invända (artikel 21):** säg nej till statistik i webbplatsens samtyckesverktyg eller slå på Global Privacy Control i webbläsaren. Då skickas inget mer. Uppgifter som redan skickats finns kvar i dygnets räkning och i dygnssummorna. Om webbplatsen använder ett annat samtyckesverktyg än de som anges ovan kan du använda Global Privacy Control eller kontakta webbplatsens ägare.' },
      ],
    },
    {
      id: 'visitor-analytics',
      heading: '6.4 Besöksanalys (kräver samtycke till statistik)',
      blocks: [
        { type: 'p', text: 'Besöksanalys i cookiefritt och fullt läge startar **först när du har gett samtycke till statistik**. Den omfattar:' },
        {
          type: 'list',
          items: [
            'Sidvisningar och mest besökta sidor',
            'Hänvisningar från AI – när ett besök kommer från en AI-tjänst som ChatGPT eller Perplexity (hänvisande webbplats, landningssida med bara UTM-parametrar, enhetstyp, tid på sidan)',
            'Hänvisande sidor och trafikkällor (inklusive UTM-parametrar)',
            'Sessioner, enhetstyp, webbläsare och land (för USA och Kanada även delstat eller provins), härlett från IP-adressen eller, om den saknas, uppskattat från webbläsarens tidszon',
            'Klick och klick på länkar',
            'Scrolldjup och värmekartor',
            'Formulärinteraktioner och skickade formulär. Fältinnehåll samlas inte in, med ett undantag i fullt läge och bara om webbplatsens ägare ställer in det: när ett formulär frågar hur du hörde talas om webbplatsen sparas alternativet du väljer i listan eller valfältet som en källkategori från en fast lista (till exempel ”sökmotor” eller ”podd”). Inget annat fält läses för detta, och fritext läses aldrig för det. (Hashning av en e-postadress med samtycke till marknadsföring beskrivs i avsnitt 6.5.)',
            'Händelser i e-handel och konverteringar (fullt läge)',
            'Trattsteg: ordningen på händelser inom ett besök (till exempel produktsida, varukorg, kassa), så att webbplatsen kan se hur många besök som når varje steg. Det som sparas är händelsens namn, tid, sidadress utan frågesträng och begränsade uppgifter om händelsen som webbplatsen skickar (till exempel produkt eller abonnemang). Värden som ser ut som e-postadresser eller id-nummer maskeras. Rapporterna räknar besök, inte personer.',
            'Botkontroller i webbläsaren – botprob (signaler om enhetens förmågor, skickas bara för klienter som ser automatiserade ut), fällänkar och kanarielänkar',
          ],
        },
        {
          type: 'table',
          head: ['', 'Cookiefritt läge', 'Fullt läge'],
          rows: [
            ['Cookies', 'Inga', 'Inga'],
            ['Sessionsidentifierare', 'I sessionStorage, raderas när fliken stängs; bara i minnet om webbplatsens ägare väljer det', 'I sessionStorage, raderas när fliken stängs'],
            ['Känner igen samma webbläsare mellan besök', 'Nej', 'Ja, bara på den webbplatsen (avsnitt 8)'],
            ['Konverteringar', 'Nej', 'Ja'],
            ['Klick-id från annonser', 'Nej', 'Bara med samtycke till marknadsföring (avsnitt 6.5)'],
          ],
        },
        { type: 'p', text: '**Rättslig grund:** samtycke (artikel 6.1 a i dataskyddsförordningen; artikel 5.3 i ePrivacydirektivet).' },
        { type: 'p', text: '**Samtycke i ett annat samtyckesverktyg:** om webbplatsen använder ett annat samtyckesverktyg (Cookiebot eller ett verktyg som skickar uppdateringar i Google Consent Mode) sparar CortIQ det val som verktyget rapporterar för ditt besök: ja eller nej till statistik och marknadsföring, vilket verktyg det gäller, eventuell signal från Global Privacy Control, sessionsidentifieraren och tidpunkten. Ett nej sparas bara om besöket redan mäts, så att behandlingen kan stoppas. Ingen IP-adress, User-Agent eller uppgift om land sparas med valet. Webbplatsens ägare ansvarar för själva samtycket och för att kunna visa det.' },
        { type: 'p', text: '**Återkallelse:** du kan dra tillbaka samtycket när som helst i webbplatsens cookieinställningar. Spårningen stoppas direkt, och sessionsidentifieraren och eventuella sparade klick-id raderas från webbläsaren. I fullt läge gör återkallelsen att inga nya uppgifter kopplas till din besökarprofil (avsnitt 8); redan insamlade uppgifter sparas tills lagringstiden löper ut eller du ber webbplatsens ägare radera dem. Återkallelsen påverkar inte lagligheten i behandling som skett innan.' },
      ],
    },
    {
      id: 'marketing',
      heading: '6.5 Mätning för marknadsföring och annonser (kräver samtycke till marknadsföring)',
      blocks: [
        { type: 'p', text: 'I fullt läge, och bara om du ger samtycke till **marknadsföring**, kan CortIQ också behandla:' },
        {
          type: 'list',
          items: [
            'Klick-id från annonser i sidans adress (`gclid`, `fbclid`, `msclkid`, `ttclid`, `li_fat_id`), sparade i sessionStorage under flikens session och kopplade till konverteringar.',
            'Återkoppling av konverteringar till annonsplattformar (till exempel Google Ads Enhanced Conversions), med en SHA-256-hash av en e-postadress som skickats i ett formulär tillsammans med klick-id (avsnitt 9). Spårningsskriptet hashar e-postadressen i webbläsaren; e-postadressen i klartext skickas inte till CortIQ.',
            'Koppling av ditt svar på ”hur hörde du talas om oss?” – om webbplatsens ägare kopplar in HubSpot och ställer frågan där används e-posthashen för att koppla ditt svar till din konvertering. Bara en källkategori från en fast lista sparas; svaret som du skrev det sparas inte, och kategorin skickas inte till annonsplattformar eller AI-tjänster.',
          ],
        },
        { type: 'p', text: 'Inget av detta körs i cookiefritt läge eller utan samtycke till marknadsföring. När din webbläsare skickar Global Privacy Control behandlar CortIQ-skriptet det som ett nej till marknadsföring. En SHA-256-hash av en e-postadress är fortfarande en personuppgift (pseudonymiserad) enligt dataskyddsförordningen.' },
        { type: 'p', text: '**Rättslig grund:** samtycke (artikel 6.1 a i dataskyddsförordningen; artikel 5.3 i ePrivacydirektivet).' },
      ],
    },
    {
      id: 'public-tools',
      heading: '7. Öppna verktyg',
      blocks: [
        { type: 'p', text: '**GTM-granskning.** GTM-granskningen på [/gtm-audit/](/gtm-audit/) körs i besökarens webbläsare; den uppladdade filen skickas inte till CortIQ. Efter varje granskning skickar sidan anonyma summor – antal taggar i ett intervall, antal per taggtyp, känd leverantör, fynd och migreringsklass samt granskningsmotorns version – som CortIQ lägger till dagliga räknare. Inga taggnamn, container-id, domäner, adresser, IP-adresser eller User-Agent lagras i räknarna, och inget lagras på besökarens enhet.' },
        { type: 'p', text: 'Kontrollen av cookiesamtycke och kontrollen vid byte av webbplats är Tracking Check, som kräver ett konto (avsnitt 4).' },
      ],
    },
    {
      id: 'profiling',
      heading: '8. Profilering och automatiserade beslut',
      blocks: [
        { type: 'p', text: '**På webbplatser som använder CortIQ, i fullt läge och efter samtycke till statistik,** kan CortIQ känna igen samma webbläsare mellan besök på den webbplatsen. CortIQ räknar fram en hash av webbläsarens egenskaper (User-Agent, skärm- och fönsterstorlek, tidszon, språk och plattform) med ett hemligt värde som är unikt för webbplatsen, så att samma webbläsare får ett annat värde på varje annan webbplats. Sidvisningar, sessioner och konverteringar kopplas till värdet i en besökarprofil, som kan innehålla en besökartyp (människa, AI-agent eller bot), segment och ett engagemangsvärde. Det är profilering enligt dataskyddsförordningen. Profilen låter webbplatsens ägare se besöksvägar och konverteringar och raderas efter webbplatsens lagringstid (365 dagar om inget annat är inställt). Signaler från canvas och WebGL används inte. Cookiefritt läge bygger ingen profil.' },
        { type: 'p', text: 'Klassningen av botar märker förfrågningar som mänskliga eller automatiserade; den blockerar ingen. En leadstatus som skickas från webbplatsägarens CRM (avsnitt 9) sätts av webbplatsens ägare, inte av CortIQ.' },
        { type: 'p', text: 'CortIQ fattar inga beslut som enbart grundas på automatiserad behandling och som har rättsliga eller liknande betydande följder för dig (artikel 22). CortIQ identifierar inte företag eller personer utifrån IP-adresser och poängsätter inte enskilda leads.' },
        { type: 'p', text: '**För våra egna uppgifter** (cortiq.se och CortIQ-konton) profilerar vi inte och fattar inga automatiserade beslut.' },
      ],
    },
    {
      id: 'recipients',
      heading: '9. Mottagare och personuppgiftsbiträden',
      blocks: [
        { type: 'p', text: 'Våra personuppgiftsbiträden agerar bara på våra instruktioner. När vi agerar åt en webbplatsägare är de underbiträden, och den gällande listan finns i avsnitt 6 i vårt [personuppgiftsbiträdesavtal](/dpa/#sub-processors).' },
        {
          type: 'table',
          head: ['Mottagare', 'Vad de gör', 'Vad de får'],
          rows: [
            ['Supabase, Inc. (USA)', 'Databas, inloggning och serverfunktioner', 'Alla uppgifter i CortIQ, lagrade hos AWS i Stockholm (EU)'],
            ['Loopia AB (Sverige)', 'Webbhotell för cortiq.se, som levererar dashboarden och spårningsskriptets fil', 'Åtkomstlogg: IP-adress, User-Agent, fil och tid, för att leverera filer och skydda webbplatsen (avsnitt 3); används inte för analys'],
            ['Cloudflare, Inc. (USA)', 'Förfrågningar från spårningsskriptet, det aggregerade skriptet och samtyckesbannern går via CortIQ:s Cloudflare Worker på väg till våra servrar i EU. Om webbplatsens ägare slår på integrationen med Cloudflare behandlar Cloudflare även besökares IP-adresser i sin edge för säkerhet och klassning av botar (avsnitt 6.2)', 'Varje förfrågan under överföringen, inklusive IP-adressen. Cloudflare anger landet (för USA och Kanada även delstat eller provins), som vi använder för att tillämpa integritetsreglerna där besökaren befinner sig och för rapporter per land. Inget lagras i Worker. Landet är en uppskattning: en VPN eller proxy kan ge fel land'],
            ['Resend (Plus Five Five, Inc., USA)', 'Leverans av e-post: stora rapportexporter (över 10 000 rader), e-post om tjänsten och, om webbplatsägaren slår på dem, larm och en veckorapport', 'Mottagarens adress och meddelandet; vid exporter en nedladdningslänk som slutar gälla efter en timme, inte själva rapporten'],
            ['Anthropic (USA)', 'AI-insikter i dashboarden och AI-granskning av bottrafik, med CortIQ:s egen nyckel', 'Sammanställd statistik för en webbplats (sökvägar utan frågesträng, antal, fördelning per enhet, konverteringsgrad för formulär, månadsvisa nyckeltal). För botgranskningen: botnamn, user agent för de upptäckta botarna, länder, sökvägar och antal. Inga besökaridentifierare eller IP-adresser. Delar av en sökväg som ser ut som en e-postadress, ett id eller en token maskeras; en sökväg kan ändå innehålla personuppgifter om webbplatsen lägger sådana där. Anthropic sparar normalt frågor och svar i upp till 30 dagar, längre om det behövs för att upprätthålla användningsreglerna eller krävs enligt lag'],
            ['Browserless, Inc. (USA)','Webbläsare i molnet för Tracking Check och skärmbilder av sidor. Tracking Check används i dag bara av vårt eget team', 'Adressen till sidan som ska kontrolleras, som den laddar. Inga kontouppgifter och inga uppgifter om besökare på kunders webbplatser'],
          ],
        },
        { type: 'p', text: '**Tjänster som en webbplatsägare kopplar in med sitt eget konto.** Leverantörerna agerar enligt webbplatsägarens eget avtal med dem:' },
        {
          type: 'list',
          items: [
            '**Google Ads** (Enhanced Conversions for Leads) – när webbplatsens ägare slår på återkoppling av konverteringar och samtycke till marknadsföring har getts laddas en SHA-256-hash av e-postadressen, klick-id från annonsen (gclid) och konverteringsvärdet upp till ägarens Google Ads-konto.',
            '**HubSpot** (återkoppling av leadkvalitet från CRM) – webbplatsägarens HubSpot-konto skickar en kontakts e-postadress och leadstatus till CortIQ när statusen ändras. CortIQ hashar e-postadressen direkt när den tas emot och lagrar den aldrig i klartext. Hashen och leadstatusen sparas bara om de matchar en konvertering som registrerats med samtycke till marknadsföring; annars kastas de. Om ägaren även anger en egenskap för ”hur hörde du talas om oss?” mappas värdet till en källkategori i minnet; bara kategorin sparas, enligt samma regel för matchning (avsnitt 6.5).',
            '**Google Analytics, Search Console och Bing Webmaster Tools** – CortIQ läser rapporter från webbplatsägarens egen property och kan skicka konverteringshändelser till Google Analytics.',
            '**Anthropic** (AI-assistent och GEO-analys) – med webbplatsägarens egen API-nyckel skickas relevanta analysresultat till Claude API på ägarens instruktion.',
            '**Larmkanaler** (Telegram, webhooks) – larm som webbplatsens ägare ställer in skickas dit och kan innehålla förkortad IP-adress, land och hänvisande sida för en misstänkt förfrågan.',
          ],
        },
        { type: 'p', text: 'Vi lämnar ut personuppgifter till myndigheter bara när lag kräver det. Vi säljer inte personuppgifter.' },
      ],
    },
    {
      id: 'transfers',
      heading: '10. Överföring utanför EU/EES',
      blocks: [
        { type: 'p', text: 'Uppgifterna i CortIQ lagras i EU. Grunden för överföring utanför EU/EES, per leverantör:' },
        {
          type: 'table',
          head: ['Leverantör', 'Överföring och grund'],
          rows: [
            ['Supabase', 'Uppgifterna lagras i Stockholm, men Supabase är ett amerikanskt bolag och kan komma åt dem utanför EES. Standardavtalsklausuler (artikel 46) i Supabases personuppgiftsbiträdesavtal'],
            ['Loopia', 'Sverige; ingen överföring'],
            ['Cloudflare', 'Cloudflares globala nätverk kan behandla förfrågningar utanför EU/EES. Standardavtalsklausuler (artikel 46) i Cloudflares personuppgiftsbiträdesavtal och EU–US Data Privacy Framework (artikel 45)'],
            ['Resend', 'USA. EU–US Data Privacy Framework (artikel 45), med standardavtalsklausuler i Resends personuppgiftsbiträdesavtal'],
            ['Anthropic', 'USA. Standardavtalsklausuler (artikel 46) i Anthropics personuppgiftsbiträdesavtal. Avsnitt 9 anger vad som skickas'],
            ['Browserless', 'Webbläsaren körs i Amsterdam, men Browserless lagrar och vidarebefordrar uppgifter i USA. Tracking Check används i dag bara av vårt eget team, så inga kunders kontouppgifter och inga uppgifter om besökare på kunders webbplatser når Browserless. Vi anger grunden för överföring här innan verktyget öppnas för kunder'],
            ['Tjänster som webbplatsens ägare kopplar in', 'Grunden följer ägarens eget avtal med varje leverantör'],
            ['Larmkanaler (Telegram, webhooks)', 'Webbplatsens ägare väljer dessa mottagare och ansvarar för grunden för överföring; Telegram och webhook-mottagare kan finnas utanför EU/EES'],
          ],
        },
        { type: 'p', text: 'Du kan få en kopia av skyddsåtgärderna genom att mejla info@expandtalk.se. Vi begränsar också vad som överförs, till exempel genom att hasha e-postadresser och förkorta IP-adresser. AI- och annonsfunktioner och integrationen med Cloudflare är frivilliga och slås på av webbplatsens ägare; överföringar för annonser kräver dessutom besökarens samtycke till marknadsföring.' },
      ],
    },
    {
      id: 'retention',
      heading: '11. Hur länge vi sparar uppgifter',
      blocks: [
        {
          type: 'table',
          head: ['Uppgifter', 'Lagringstid'],
          rows: [
            ['Besöksanalys och trafik från AI-botar på en webbplats: sidvisningar, sessioner, interaktioner, data för värmekartor, formuläranalys, trattsteg, konverteringshändelser (inklusive hashad e-post och klick-id), besökarprofiler, hänvisningar från AI, trafik från AI-botar, sessioner och besöksvägar för AI-agenter', 'Lagringstiden i webbplatsens GDPR-inställningar (365 dagar om inget annat är inställt). Ett dagligt jobb raderar äldre uppgifter'],
            ['Förkortad IP-adress i poster om AI-botar', '30 dagar'],
            ['Poster från serverloggar (Cloudflare)', '90 dagar, eller webbplatsens lagringstid om den är kortare'],
            ['Poster om upptäckta botar och statistik om botar per timme', '365 dagar'],
            ['Aggregerad mätning: dygnets slumpvärde och besöksposter (hash)', 'Raderas när dygnet är slut i webbplatsens rapporttidszon, normalt inom en timme, alltså senast cirka 26 timmar efter att de skapats. IP-adress och User-Agent lagras inte'],
            ['Aggregerad mätning: dygnssummor', 'Webbplatsens lagringstid (365 dagar om inget annat är inställt)'],
            ['Registreringar av samtycke (bevis på samtycke)', '2 år. Själva samtyckesvalet slutar gälla tidigare: 12 månader efter att du godkänt, 6 månader efter att du valt endast nödvändiga, om inget annat är inställt'],
            ['Samtyckesval som rapporterats av ett annat samtyckesverktyg', '90 dagar efter det senaste valet'],
            ['Kontouppgifter', 'Så länge kontot finns; raderas inom 30 dagar efter att det avslutats'],
            ['Loggar över anrop till API och MCP', 'User-Agent 90 dagar; resten tills API-nyckeln raderas. IP-adressen lagras inte'],
            ['Logg över verktygsanrop via MCP', '400 dagar, eller tills webbplatsen raderas'],
            ['Tracking Check', 'Detaljerade observationer 90 dagar; körningar, fynd och scheman tills de raderas'],
            ['Kontaktformuläret för företag', '12 månader efter din senaste kontakt med oss'],
            ['Begäran om att utöva dina rättigheter', '1 år efter att begäran är klar, senast 3 år'],
            ['Loggar över förfrågningar hos Supabase (API- och databasloggar)', 'Högst 90 dagar, beroende på Supabase-abonnemang'],
            ['Loggar från CortIQ:s Cloudflare Worker', 'Högst 7 dagar'],
            ['Åtkomstloggar hos Loopia (webbhotell för cortiq.se)', 'Loopias egen lagringstid för loggar; vi anger tiden här när Loopia har bekräftat den'],
          ],
        },
        { type: 'p', text: 'När en webbplats raderas från CortIQ försvinner alla dess uppgifter direkt. Du kan när som helst be om att uppgifterna raderas tidigare på info@expandtalk.se.' },
      ],
    },
    {
      id: 'security',
      heading: '12. Säkerhet',
      blocks: [
        {
          type: 'list',
          items: [
            'All trafik går över HTTPS/TLS.',
            'I besöksdata förkortas IP-adresser innan de lagras. E-postadresser från formulär på kunders webbplatser hashas i webbläsaren; de som kommer från HubSpot hashas när de tas emot.',
            'Säkerhet på radnivå i databasen håller isär varje kunds uppgifter. Bara de som driver CortIQ har administrativ åtkomst.',
            'Lösenord lagras bara som hash hos vår leverantör för inloggning.',
            'Webbplatsen cortiq.se skickar en tvingande Content Security Policy, och webbplatsägare kan låsa spårningsskriptet med Subresource Integrity.',
          ],
        },
        { type: 'p', text: 'Vi anmäler personuppgiftsincidenter till Integritetsskyddsmyndigheten (IMY) utan onödigt dröjsmål och om möjligt inom 72 timmar, om det inte är osannolikt att incidenten medför en risk för dina rättigheter. Vi informerar dig direkt när risken är hög (artikel 34). För uppgifter på kunders webbplatser informerar vi webbplatsens ägare utan onödigt dröjsmål. Läs mer om [säkerhet](/security/) (på engelska).' },
      ],
    },
    {
      id: 'rights',
      heading: '13. Dina rättigheter',
      blocks: [
        { type: 'note', tone: 'info', text: '**Din rätt att invända (artikel 21).** Du kan när som helst invända mot behandling som grundas på berättigat intresse. För cortiq.se, ditt konto och kontakt med oss (avsnitt 3–5) mejlar du info@expandtalk.se. För mätning på en webbplats som använder CortIQ (avsnitt 6.1–6.3) kontaktar du webbplatsens ägare. Behandlingen upphör då, om det inte finns tvingande berättigade skäl som väger tyngre än dina intressen eller uppgifterna behövs för ett rättsligt anspråk.' },
        {
          type: 'table',
          head: ['Rättighet', 'Vad den innebär'],
          rows: [
            ['Tillgång (artikel 15)', 'Få en kopia av de personuppgifter vi har om dig'],
            ['Rättelse (artikel 16)', 'Få felaktiga uppgifter rättade'],
            ['Radering (artikel 17)', 'Få dina uppgifter raderade, om vi inte måste spara dem'],
            ['Begränsning (artikel 18)', 'Få oss att begränsa hur vi använder dina uppgifter, till exempel medan vi kontrollerar en uppgift du ifrågasätter'],
            ['Dataportabilitet (artikel 20)', 'Få uppgifter som du gett oss, enligt avtal eller samtycke, i ett strukturerat, maskinläsbart format'],
            ['Invändning (artikel 21)', 'Invända mot behandling som grundas på berättigat intresse (se rutan ovan)'],
            ['Återkalla samtycke (artikel 7.3)', 'När som helst, i webbplatsens cookieinställningar'],
          ],
        },
        { type: 'p', text: '**Så gör du:** mejla info@expandtalk.se med ditt namn, din e-postadress och vilken rättighet du vill använda. Vi svarar utan onödigt dröjsmål och senast inom en månad. Vid komplicerade eller många förfrågningar kan vi förlänga tiden med ytterligare två månader, och då meddelar vi dig inom den första månaden (artikel 12.3).' },
        { type: 'p', text: 'Om dina uppgifter samlades in på en webbplats som använder CortIQ är webbplatsens ägare personuppgiftsansvarig. Skicka din begäran till ägaren; vi hjälper ägaren att svara.' },
        { type: 'p', text: 'Du kan klaga hos en tillsynsmyndighet. I Sverige är det Integritetsskyddsmyndigheten (IMY), [imy.se](https://www.imy.se/).' },
      ],
    },
    {
      id: 'california',
      heading: '14. Boende i Kalifornien',
      blocks: [
        { type: 'p', text: 'Det här avsnittet gäller dig som bor i Kalifornien och omfattas av California Consumer Privacy Act (CCPA). Avsnittet gäller personuppgifter vi hanterar för egen räkning: besökare på cortiq.se och kontoinnehavare i CortIQ. Uppgifter som samlas in på en kunds webbplats behandlas för webbplatsägarens räkning enligt vårt personuppgiftsbiträdesavtal; skicka förfrågningar om dem till webbplatsens ägare (avsnitt 2).' },
        { type: 'p', text: '**Kategorier vi samlar in, och varför:**' },
        {
          type: 'list',
          items: [
            '**Identifierare:** e-postadress och konto-id (kontoinnehavare); IP-adress (förkortad innan vi lagrar den i vår databas; webbhotellets åtkomstloggar registrerar den i sin helhet, avsnitt 9); en sessionsidentifierare på cortiq.se efter att du godkänt statistik; API-nycklar och anropsloggar (avsnitt 4).',
            '**Känsliga personuppgifter (inloggning till konto):** e-postadress och lösenord. Vår leverantör Supabase lagrar lösenordet bara som hash. Vi använder det bara för att ge dig åtkomst till ditt konto och skydda det.',
            '**Aktivitet på internet eller andra elektroniska nätverk:** visade sidor, klick, scrolldjup, hänvisande sida och enhetstyp på cortiq.se, bara efter att du godkänt statistik; din användning av dashboarden.',
            '**Geografisk position (bara ungefärlig):** land, och för USA och Kanada delstat eller provins. Vi samlar inte in exakt position.',
          ],
        },
        { type: 'p', text: 'Vi samlar in detta från dig och din webbläsare för att tillhandahålla, skydda och förbättra tjänsten och cortiq.se, svara på dina förfrågningar och uppfylla rättsliga förpliktelser. De senaste 12 månaderna har vi lämnat ut identifierare, känsliga personuppgifter (inloggning till konto), aktivitet på internet eller andra elektroniska nätverk och geografisk position till tjänsteleverantörerna i avsnitt 9, bara för att driva, leverera och skydda tjänsten och skicka e-post du begär; Anthropic får bara den statistik och de botuppgifter som anges i avsnitt 9. Lagringstider beskrivs i avsnitt 11.' },
        { type: 'p', text: '**Försäljning och delning:** vi säljer inte personuppgifter om besökare på cortiq.se eller kontoinnehavare, och vi delar dem inte för beteendebaserad annonsering över olika sammanhang (cross-context behavioral advertising). Webbplatsen cortiq.se laddar inga annonspixlar eller spårningsskript från tredje part. Vi har inte sålt eller delat sådana uppgifter de senaste 12 månaderna, och vi har ingen faktisk kännedom om att vi sålt eller delat personuppgifter om konsumenter under 16 år. Vi använder eller lämnar ut känsliga personuppgifter bara för de ändamål som tillåts i Cal. Code Regs. tit. 11, §7027(m), och inte för att dra slutsatser om dina egenskaper.' },
        { type: 'p', text: '**Signaler om opt-out:** eftersom vi inte säljer eller delar personuppgifter finns det inget att välja bort på cortiq.se med en sådan signal, till exempel Global Privacy Control. Om din webbläsare skickar den behandlar CortIQ-skriptet det som ett nej till marknadsföring för den webbläsaren; det ändrar inte statistik som du godkänt i bannern. Du kan slå på Global Privacy Control i webbläsarens inställningar eller med ett tillägg. Inget annonsnätverk eller annan tredje part samlar in personuppgifter via cortiq.se om din aktivitet på nätet över tid och mellan webbplatser; våra personuppgiftsbiträden i avsnitt 9 agerar bara för vår räkning.' },
        { type: 'p', text: '**Dina rättigheter:**' },
        {
          type: 'list',
          items: [
            '**Veta och få tillgång** till de personuppgifter vi har samlat in om dig, inklusive kategorier, källor, ändamål, kategorierna av tredje parter vi lämnar ut dem till och de specifika uppgifter vi har',
            '**Radera** personuppgifter vi samlat in från dig, med vissa undantag',
            '**Rätta** felaktiga personuppgifter',
            '**Välja bort** försäljning eller delning och **begränsa** användningen av känsliga personuppgifter (vi gör inget av det, som beskrivs ovan)',
            '**Inte diskrimineras eller utsättas för repressalier** för att du använder rättigheterna',
          ],
        },
        { type: 'p', text: 'Mejla info@expandtalk.se med ”California privacy request” i ämnesraden. Vi bekräftar mottagandet inom 10 arbetsdagar och svarar inom 45 dagar; om vi behöver upp till 45 dagar till säger vi varför inom de första 45 dagarna. För att bekräfta din identitet jämför vi uppgifterna du lämnar med dem vi har, till exempel genom att svara till e-postadressen för ditt konto. Du kan använda ett befullmäktigat ombud; vi ber då om din undertecknade fullmakt och kan be dig bekräfta din identitet direkt.' },
      ],
    },
    {
      id: 'cookies',
      heading: '15. Cookies och lagring i webbläsaren',
      blocks: [
        { type: 'p', text: 'En kortare översikt finns på [sidan om cookies](/cookies/) (på engelska). CortIQ:s spårningsskript och CortIQ:s samtyckesbanner sätter inga cookies, i något läge. Om en webbplats använder ett annat samtyckesverktyg gäller det verktygets egen lagring i stället för samtyckesposterna nedan.' },
        {
          type: 'table',
          head: ['Namn', 'Typ', 'Ändamål', 'Livslängd', 'Kategori'],
          rows: [
            ['`site_cookie_consent`', 'localStorage', 'Dina samtyckesval, som spårningsskriptet läser innan något mäts och som det aggregerade skriptet (avsnitt 6.3) läser för att upptäcka ett nej', '12 månader efter att du godkänt, 6 månader efter att du valt endast nödvändiga, om inget annat är inställt; sedan tillfrågas du igen', 'Nödvändig'],
            ['`user_consent`', 'sessionStorage', 'Kopia av dina samtyckesval för fliken, satt av samtyckesbannern', 'Flikens session', 'Nödvändig'],
            ['`site_consent`', 'Cookie', 'Ditt samtyckesval; sätts bara av cortiq.se:s egen banner', '12 månader', 'Nödvändig'],
            ['`cortiq_session_id`', 'sessionStorage', 'Identifierare per session. Skrivs inte på cookiefria webbplatser som valt att bara använda minnet', 'Flikens session', 'Samtycke till statistik'],
            ['`cortiq_session_expires`', 'sessionStorage', 'När sessionsidentifieraren slutar gälla efter inaktivitet (30 minuter om inget annat är inställt), så att en ny session kan börja. Skrivs inte på cookiefria webbplatser som valt att bara använda minnet', 'Flikens session', 'Samtycke till statistik'],
            ['`_ciq_adp`', 'sessionStorage', 'Räknare för siddjup, skrivs efter samtycke till statistik, i båda lägena, bara för klienter som klassats som automatiserade', 'Flikens session', 'Samtycke till statistik'],
            ['`cortiq_click_ids`', 'sessionStorage', 'Klick-id från annonser i landningsadressen; bara fullt läge', 'Flikens session', 'Samtycke till marknadsföring'],
            ['`theme`', 'localStorage', 'Ljust eller mörkt tema på cortiq.se, bara om du byter tema', 'Tills den rensas', 'Nödvändig'],
            ['`sb-…-auth-token`', 'localStorage', 'Inloggad session i dashboarden, bara när du loggar in', 'Tills du loggar ut', 'Nödvändig'],
          ],
        },
        { type: 'p', text: 'När du drar tillbaka samtycket tas `cortiq_session_id`, `cortiq_session_expires` och `cortiq_click_ids` bort. Det aggregerade skriptet (avsnitt 6.3), om det är påslaget, skriver inget till din webbläsare.' },
        { type: 'p', text: 'Spårningsskript till och med version 5.5.15 skickar vissa förfrågningar direkt till våra serverfunktioner på supabase.co efter samtycke till statistik; den servern, som drivs av vår leverantör Supabase bakom Cloudflare, kan då sätta en cookie för botskydd, `__cf_bm` (HttpOnly, begränsad till webbplatsen du besöker, 30 minuter). CortIQ läser eller använder den inte.' },
        { type: 'p', text: '**Do Not Track och Global Privacy Control:** cortiq.se ändrar inte sitt beteende vid en Do Not Track-signal, eftersom mätningen på cortiq.se redan väntar på ditt val i bannern. När din webbläsare skickar Global Privacy Control behandlar CortIQ-skriptet det som ett nej till marknadsföring.' },
      ],
    },
    {
      id: 'not-without-consent',
      heading: '16. Tekniker vi inte använder utan samtycke',
      blocks: [
        { type: 'p', text: 'Utan samtycke använder CortIQ **inte**:' },
        {
          type: 'list',
          items: [
            '**Cookies för analys eller annonser** (CortIQ sätter inte cookies från Google Analytics eller Facebook Pixel, som `_ga` eller `_fbp`)',
            '**Besöksanalys i cookiefritt eller fullt läge** (sessioner, klick, scrolldjup, värmekartor, formulärinteraktioner)',
            '**Någon lagring på din enhet** för mätning (cookies, localStorage, sessionStorage)',
            '**Enhetsfingeravtryck för identifiering** (webbläsarens egenskaper som i avsnitt 8, canvas, WebGL, avläsning av typsnitt)',
            '**Identifierare som gäller längre än ett dygn** (hashen av IP-adress och User-Agent i avsnitt 6.3 byts varje dygn och raderas när dygnet är slut)',
            '**Klick-id från annonser** (`gclid`, `fbclid` med flera)',
          ],
        },
        { type: 'note', tone: 'info', text: 'Cookiefri drift tar inte bort kravet på samtycke. Enligt ePrivacydirektivet kräver lagring eller avläsning av information på en enhet för analys samtycke, oavsett om cookies används och oavsett om skriptet körs på webbplatsens egen domän. Undantaget är aggregerad mätning (avsnitt 6.3). Webbplatsens ägare kan slå på den; den lagrar inget på din enhet och stoppas vid ett nej eller Global Privacy Control. Om den kräver samtycke är inte avgjort, och webbplatsens ägare bestämmer.' },
      ],
    },
    {
      id: 'changes',
      heading: '17. Ändringar i policyn',
      blocks: [
        { type: 'p', text: 'Vi uppdaterar policyn när vår behandling ändras. Datumet högst upp visar den senaste versionen. Vid en väsentlig ändring meddelar vi kontoinnehavare via e-post innan ändringen börjar gälla. Tidigare versioner finns i den öppna ändringshistoriken: [från 4 december 2026](https://github.com/ExpandTalk-Corporation/Cortiq/commits/main/src/content/privacy-sv.ts) och [den engelska versionen före det](https://github.com/ExpandTalk-Corporation/Cortiq/commits/main/src/pages/Privacy.tsx). Om den svenska och den engelska versionen skiljer sig åt gäller den engelska.' },
      ],
    },
    {
      id: 'contact-us',
      heading: '18. Kontakt',
      blocks: [
        { type: 'p', text: 'Expandtalk Corporation AB, Parmmätaregatan 4B, 417 04 Göteborg. E-post: info@expandtalk.se.' },
      ],
    },
  ],
  related: [
    { label: 'Privacy policy (English)', path: '/privacy/' },
    { label: 'Cookies och lagring i webbläsaren (på engelska)', path: '/cookies/' },
    { label: 'Användarvillkor (på engelska)', path: '/terms/' },
  ],
};
