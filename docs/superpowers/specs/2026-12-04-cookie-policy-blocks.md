# Cookie policy draft — fixed text blocks (sv + en)

Status: `reviewed_agent` 2026-12-04 (jurist agent; not an approval) — wording source for
`_shared/privacy-intel/policy-blocks.ts` (spec `2026-12-02-privacy-intelligence-fact-registry-design.md` §5.2). Lawyer
questions L12 (necessary cookies) and L13 (these blocks). Owner: Daniel. Based on the owner's Swedish template
(2026-12-04), with the review corrections listed at the end and the jurist-agent review ("Agent review" at the end).

Rules for every block:

- `{name}` = a value filled from settings or facts. A missing value becomes `[Fyll i: …]` / `[Fill in: …]` and an Open
  item. A block never states a fact on its own: retention values, vendors, legal bases, roles and transfer bases come
  only from generated sentences (§5.2).
- A block marked *conditional* is used only when its condition holds; otherwise it is left out.
- No approval wording ("uppfyller", "compliant", "GDPR-säker"), no "no consent needed".

---

## B0 `header.draft_label`

**sv:** Utkast — tekniskt underlag för er jurist, inte juridisk rådgivning. Ta bort denna rad och bilagorna "Öppna
punkter" och "Faktaunderlag" innan policyn publiceras.

**en:** Draft — technical input for your lawyer, not legal advice. Remove this line and the "Open items" and "Fact
basis" appendices before publishing the policy.

## B1 `intro`

**sv:** Den här cookiepolicyn gäller webbplatsen {site_url} ("webbplatsen"), som tillhandahålls av {controller_name}
("vi"). Vi använder cookies och liknande tekniker (nedan kallat "cookies"). Här beskriver vi vilka cookies som används,
varför, hur länge de sparas och hur du gör dina val.

**en:** This cookie policy applies to the website {site_url} (the "website"), provided by {controller_name} ("we"). We
use cookies and similar technologies (together called "cookies" below). Here we describe which cookies are used, why,
how long they are kept and how you make your choices.

## B1a `intro.third_parties` — conditional: third-party cookies or third-party requests in the inventory

**sv:** Vissa cookies placeras eller läses av andra företag som vi anlitar. De anges i avsnittet om mottagare och i
cookieförteckningen.

**en:** Some cookies are placed or read by other companies we use. They are listed in the section on recipients and in
the cookie list.

## B2 `what_cookies`

**sv:** En cookie är en liten textfil som webbplatsen sparar i din webbläsare. Informationen i cookien kan skickas
tillbaka till oss eller till de företag som placerat den när du besöker webbplatsen igen.

**en:** A cookie is a small text file that the website stores in your browser. The information in the cookie can be
sent back to us, or to the companies that placed it, when you visit the website again.

## B2a `what_cookies.other_storage` — conditional: `storage_key` rows or pixel requests in the inventory

**sv:** Webbplatsen använder också liknande tekniker, till exempel lagring i webbläsaren (local storage eller session
storage) och små bilder eller anrop som skickar information till en leverantör (pixlar). Samma regler gäller för dem
som för cookies.

**en:** The website also uses similar technologies, such as storage in the browser (local storage or session storage)
and small images or requests that send information to a vendor (pixels). The same rules apply to them as to cookies.

## B3 `category.necessary` — wording pending L12

**sv:** Vissa cookies är nödvändiga för att överföra din kommunikation eller för att ge dig en tjänst som du
uttryckligen har bett om, till exempel för att komma ihåg ditt val i cookiebannern, hålla dig inloggad, spara din
varukorg eller skydda dina inloggningar. Sådana cookies får placeras utan samtycke enligt {storage_exemption_law}.
Undantaget gäller bara lagringen. När cookierna innebär att vi behandlar personuppgifter behöver vi också en rättslig
grund enligt dataskyddsförordningen (GDPR). Vi använder {legal_basis_necessary}{legitimate_interest_clause}.

`{legitimate_interest_clause}` (only when the declared basis is art. 6.1 f): ". Vårt berättigade intresse är
{legitimate_interest}" / ". Our legitimate interest is {legitimate_interest}".

**en:** Some cookies are necessary to transmit your communication or to provide a service you have explicitly asked
for, for example to remember your choice in the cookie banner, keep you logged in, keep your shopping basket or protect
your logins. Such cookies may be placed without consent under {storage_exemption_law}. The exemption covers only the
storage. Where the cookies involve processing of personal data, we also need a legal basis under the General Data
Protection Regulation (GDPR). We rely on {legal_basis_necessary}{legitimate_interest_clause}.

`{storage_exemption_law}` comes from the customer's establishment (SE: "9 kap. 28 § andra stycket lagen (2022:482) om
elektronisk kommunikation" / "Chapter 9, Section 28, second paragraph of the Swedish Electronic Communications Act
(2022:482)"); no entry for the establishment → placeholder.

The examples are generated: only those the inventory shows (consent record, login, basket, security) are named.
Typically covered by the exemption: consent record, login/session, basket, language choice, load balancing, security
of a requested service. Not covered: statistics (PTS), A/B tests, ads and measurement, social plug-in tracking. A
cookie categorised necessary whose registry purpose is one of the latter → `configuration_mismatch`, Open item.

## B4 `category.consent`

**sv:** Vi placerar eller läser cookies för {category_name_lower} först när du har samtyckt ({consent_storage_law}).
Den behandling av personuppgifter som följer sker med stöd av ditt samtycke (artikel 6.1 a i dataskyddsförordningen,
GDPR).

**en:** We place or read cookies for {category_name_lower} only after you have consented ({consent_storage_law}). The
resulting processing of personal data is based on your consent (Article 6(1)(a) of the General Data Protection
Regulation, GDPR).

`{consent_storage_law}` from the establishment: SE → "9 kap. 28 § första stycket lagen om elektronisk kommunikation" /
"Chapter 9, Section 28, first paragraph of the Swedish Electronic Communications Act"; else placeholder.

The purpose and vendor sentences before this block are generated and name the **types of data** collected per
category (from the vendor registry; PTS asks for it). Missing data types → Open item. The consent-state sentence after
it ("blocked until consent" or the cookieless variant) is generated per §5.2.

## B4a `consent_state.blocked` — generated condition: verified in `none` and `reject` on every tested page

**sv:** Skripten (taggarna) för {category_name_lower} hålls blockerade tills du har samtyckt. Om du inte samtycker
samlas ingen information in genom dem.

**en:** The scripts (tags) for {category_name_lower} are blocked until you consent. If you do not consent, no
information is collected through them.

## B4b `consent_state.cookieless` — generated condition: requests with denied signals, no cookies. High risk.

**sv:** Om du inte samtycker placeras inga cookies för {category_name_lower}. Webbplatsen skickar ändå begränsade anrop
utan cookies från din webbläsare till {vendor_name}. Anropen innehåller {cookieless_contents}, och din IP-adress
behandlas när de tas emot. {vendor_name} använder dem för {cookieless_purpose}. Vi stöder anropen på
{cookieless_legal_basis}.

**en:** If you do not consent, no cookies for {category_name_lower} are placed. The website still sends limited
requests without cookies from your browser to {vendor_name}. The requests contain {cookieless_contents}, and your IP
address is processed when they are received. {vendor_name} uses them for {cookieless_purpose}. We base these requests
on {cookieless_legal_basis}.

`{cookieless_legal_basis}` is **always** a placeholder; CortIQ never fills it. Always with a high-priority Open item:
"Anropen kan kräva samtycke enligt 9 kap. 28 § LEK och artikel 5.3 i ePrivacydirektivet (EDPB riktlinjer 2/2023).
Er jurist behöver bedöma om de får skickas före samtycke." / "The requests may require consent under the national
ePrivacy rule and Article 5(3) of the ePrivacy Directive (EDPB Guidelines 2/2023). Your lawyer needs to assess whether
they may be sent before consent." (L13)

## B5 `enhanced_conversions` — conditional: §5.2 section 3.x

**sv:** Om du har samtyckt till {ec_category_lower} och skickar {conversion_form_label} kan {ec_fields} skickas till
{vendor_name} i hashad form. Hashning gör om uppgifterna till en teckensträng innan de skickas. Det gör dem inte
anonyma, och de räknas fortfarande som personuppgifter. {vendor_name} jämför teckensträngen med uppgifter som
leverantören redan har. Vi skickar uppgifterna med stöd av ditt samtycke (artikel 6.1 a GDPR). {vendor_name} tar emot
dem som {ec_vendor_role}. {vendor_name} använder dem för att mäta om våra annonser har lett till
{conversion_form_label}. Du kan skicka {conversion_form_label} även om du inte samtycker.

**en:** If you have consented to {ec_category_lower} and submit {conversion_form_label}, {ec_fields} may be sent to
{vendor_name} in hashed form. Hashing turns the data into a string of characters before it is sent. This does not make
it anonymous, and it is still personal data. {vendor_name} compares the string with data it already holds. We send the
data based on your consent (Article 6(1)(a) GDPR). {vendor_name} receives it as {ec_vendor_role}. {vendor_name} uses
it to measure whether our ads led to {conversion_form_label}. You can submit {conversion_form_label} without
consenting.

`{ec_vendor_role}` only from the vendor registry with a source; else placeholder (L10).

## B6 `ip_address` — conditional: a vendor documents IP processing for a purpose the site uses

**sv:** När din webbläsare kontaktar {vendor_name} behandlas din IP-adress, även om den inte sparas.

**en:** When your browser contacts {vendor_name}, your IP address is processed, even if it is not stored.

## B7 `consent.choice_and_withdrawal`

**sv:** När du besöker webbplatsen första gången visas en cookiebanner där du väljer vilka kategorier du godkänner. Det
är lika enkelt att neka som att godkänna, och du kan använda webbplatsen även om du nekar. Ditt val sparas i
{consent_record_lifetime}, och därefter frågar vi igen. Du kan när som helst ändra eller återkalla ditt samtycke via
{cookie_settings_link}. Det är lika enkelt att återkalla samtycket som att lämna det. Ett återkallat samtycke påverkar
inte den behandling som redan har skett.

**en:** When you first visit the website, a cookie banner lets you choose which categories you accept. Refusing is as
easy as accepting, and you can use the website even if you refuse. Your choice is kept for {consent_record_lifetime},
after which we ask again. You can change or withdraw your consent at any time via {cookie_settings_link}. Withdrawing
consent is as easy as giving it. Withdrawing consent does not affect processing that has already taken place.

Conditions; a sentence whose condition is not met is dropped and an Open item is raised:
- "Lika enkelt att neka": the banner configuration read or the test shows a refuse option on the first layer.
- "Kan använda webbplatsen även om du nekar": the `reject` test shows no cookie wall.
- "Lika enkelt att återkalla": a link or button that reopens the cookie settings is found on every tested page.
- `{consent_record_lifetime}`: the consent cookie's or storage key's lifetime from the inventory; else placeholder.

## B8 `browser_settings`

**sv:** Du kan också radera cookies i din webbläsare, blockera vissa cookies eller välja att få en fråga varje gång en
cookie ska placeras. Se hjälpavsnittet i din webbläsare. Om du blockerar alla cookies kan delar av webbplatsen sluta
fungera, och cookiebannern visas vid varje besök. Raderar du cookies placeras nödvändiga cookies igen vid nästa besök,
och övriga cookies först efter nytt samtycke.

**en:** You can also delete cookies in your browser, block some cookies, or choose to be asked each time a cookie is to
be placed. See your browser's help section. If you block all cookies, parts of the website may stop working and the
cookie banner is shown on every visit. If you delete cookies, necessary cookies are placed again on your next visit,
and other cookies only after new consent.

## B9 `rights.eu` — markets eu/eea

**sv:** När vi behandlar personuppgifter genom cookies har du rätt att begära tillgång till dina uppgifter, rättelse,
radering och begränsning av behandlingen. Du har rätt att, av skäl som rör din särskilda situation, invända mot
behandling som grundar sig på intresseavvägning, och att när som helst återkalla ett samtycke.{direct_marketing_clause}
För uppgifter som behandlas med stöd av samtycke har du under vissa förutsättningar rätt att få ut dem i ett format som
kan överföras till någon annan (dataportabilitet). Kontakta oss via uppgifterna nedan. Vi kan behöva be om mer
information för att identifiera dig. Du har också rätt att lämna klagomål till {supervisory_authority} eller till
tillsynsmyndigheten i det EU- eller EES-land där du bor eller arbetar. Fullständig information om hur vi behandlar
personuppgifter finns i vår integritetspolicy: {privacy_policy_url}.

**en:** When we process personal data through cookies, you have the right to request access to your data,
rectification, erasure and restriction of processing. You have the right to object, on grounds relating to your
particular situation, to processing based on legitimate interests, and to withdraw consent at any time.
{direct_marketing_clause} For data processed on the basis of consent, you have, under certain conditions, the right to
receive it in a format that can be transferred to someone else (data portability). Contact us using the details below.
We may need to ask for more information to identify you. You also have the right to lodge a complaint with
{supervisory_authority} or with the supervisory authority in the EU or EEA country where you live or work. Full
information on how we process personal data is in our privacy policy: {privacy_policy_url}.

`{supervisory_authority}` from the establishment: SE → "Integritetsskyddsmyndigheten (IMY), www.imy.se" / "the Swedish
Authority for Privacy Protection (IMY), www.imy.se". Other establishments without an entry → placeholder.

`{direct_marketing_clause}` (art. 21.2) only when a category is used for direct marketing on legitimate interests:
" Du kan alltid invända mot behandling för direkt marknadsföring." / " You can always object to processing for direct
marketing."

## B9a `profiling` — conditional: a category with purpose `ad_personalization` (remarketing) in the inventory

**sv:** Uppgifterna från {category_name_lower} används för att anpassa annonser efter dina intressen (profilering). Mer
information om profileringen finns i vår integritetspolicy: {privacy_policy_url}.

**en:** The data from {category_name_lower} is used to tailor ads to your interests (profiling). More information on
the profiling is in our privacy policy: {privacy_policy_url}.

## B10 `contact`

**sv:** Frågor om cookiepolicyn eller vår användning av cookies: {controller_name}, org.nr {org_number}, {address},
{contact_email}.{dpo_clause}

**en:** Questions about this cookie policy or our use of cookies: {controller_name}, company reg. no. {org_number},
{address}, {contact_email}.{dpo_clause}

`{dpo_clause}` follows the declared kind (rev 5): `appointed_dpo` → " Dataskyddsombud: {dpo_contact}." / " Data
protection officer: {dpo_contact}."; `privacy_contact` → " Kontaktperson för dataskyddsfrågor: {dpo_contact}." /
" Contact for data protection questions: {dpo_contact}."; kind not declared → placeholder. Never "dataskyddsombud" for
a contact who is not formally appointed.

---

## Corrections made to the owner's template

| Template | Change | Why |
|---|---|---|
| 3.1 "intresseavvägning (artikel 6.1 f)" for all necessary cookies | Storage exemption and GDPR basis separate; basis declared per purpose, never defaulted (B3) | LEK 9:28 and GDPR art. 6 are separate assessments (L12) |
| 3.1 "upphör senast efter ett år" | Dropped from the block; a ceiling only when facts support it (§5.2) | Not true for every site |
| 3.2 "Google Analytics version X", "lagras normalt i upp till två år", "två månader" | Generated from registry and declared facts | Values differ per site and setting |
| 3.2 "lagrar inte fullständiga IP-adresser" | B6: IP is processed even if not stored | Not storing ≠ not processing |
| 3.3 "upp till 13 månader" | Generated per cookie | `_gcl_*` is documented at 90 days; 13 months applies to other ad cookies |
| 4 "Personuppgiftsbiträde" heading, Google = processor | "Recipients and vendors"; role per function from the registry, else placeholder (L10) | Google's role depends on the feature and data-sharing settings |
| 5 "Googles taggar hålls blockerade" always | B4a only when verified; B4b for cookieless requests; otherwise an Open item | Wrong under advanced Consent Mode |
| 5 Enhanced conversions inside the withdrawal text | Own block under marketing (B5); "hashed ≠ anonymous" | Clarity; hashed data is still personal data |
| 5 "Namn och övrigt innehåll skickas inte" | Only when declared, labelled declared | Automatic EC can collect more fields |
| 6 deleting cookies | B8 adds: necessary cookies come back without consent | Accuracy |
| — | B2a local/session storage and pixels; B1a third parties conditional | Other technologies must be described when used |
| — | Link to cookie settings and privacy policy as placeholders when missing | Withdrawal must be practical; art. 13 lives in the privacy policy |

---

## Agent review 2026-12-04 (`reviewed_agent`, not an approval)

Jurist agent. Sources checked: SFS 2022:482 9 kap. 28 §, GDPR art. 4.5, 6, 7.3, 13, 20.1, 21.1–2, 77.1 and recital 26,
PTS "Kakor (cookies)" (https://pts.se/internet-och-telefoni/kakor-cookies/), EDPB Guidelines 2/2023 on the technical
scope of art. 5(3) ePrivacy Directive (v2.0, 2024-10-07). Not checked: WP29 opinion 04/2012 (exemption examples), the
Digital Omnibus proposal.

Applied:
- B3: narrower exemption wording (transmission or a service explicitly requested), second paragraph named, the
  exemption covers storage only, a GDPR basis is needed on top; examples generated from the inventory.
- B4: the storage consent rule named next to art. 6.1 a; "place or read"; data types per category (PTS).
- B4a: "skripten (taggarna)"; verified on every tested page.
- B4b: IP processing stated; legal basis always a placeholder with a high-priority Open item.
- B5: matching sentence, legal basis, vendor role from the registry only.
- B7: withdrawal as easy as consent (art. 7.3), consent record lifetime and re-ask, three verified conditions.
- B8: the banner returns on every visit when all cookies are blocked.
- B9: art. 21.1 wording, art. 21.2 clause, complaint in the country of residence or work (art. 77.1).
- B9a: profiling reference (art. 13.2 f via the privacy policy).

**For the human lawyer:**
1. B4b: may cookieless requests be sent before consent? High priority (L13).
2. B3: third-party bot protection (reCAPTCHA and similar), long-lived preference cookies, how long a lifetime the
   exemption allows (L12).
3. B5: the vendor's role for enhanced conversions (L10).
4. If the Digital Omnibus moves the cookie rule into the GDPR, B3 and B4 need a new review (L12).
