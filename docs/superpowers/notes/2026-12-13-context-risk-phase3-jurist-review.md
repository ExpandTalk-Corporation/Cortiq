# Jurist-agent review — context privacy risk phase 3 (owner copy)

Date: 2026-12-13. Agent: `jurist`. Status: **reviewed_agent — not approval**. The gate (`privacy_risk_test_sites`) stays until lawyer questions L14, L15 and L16 are answered.

Corrected 2026-12-24: `EVENT_NOTE` says "This section does not show the event name", not "CortIQ does not store
the event name" as suggested below. The stored report can hold the event name in a request address, so the suggested
sentence would be untrue; `owner-risk.test.mjs` keeps it out.

Applied in `owner-copy.ts`: the other four required changes, plus suggestion 8 (sex life label). The other suggestions are tracked as deferred.

---

## Review: owner-only context privacy risk copy (phase 3)

Status: reviewed_agent. This is not approval. L14, L15 and L16 are still open with the lawyer.

**What I checked against the source.** I checked GDPR art. 9(1) and 9(2)(a) against the official English text of Regulation (EU) 2016/679 (CELEX 32016R0679), fetched from the Publications Office (Cellar) in this session. I did not rely on any other legal source. C-252/21 and C-184/20 are not cited below, because I did not verify them.

### Verdicts

**1. The copy describes observations and states no legal conclusion: change required.**
- `ACCEPT_STATE_NOTE` says "a banner choice may not be the explicit consent that art. 9(2)(a) asks for." This is a hedged legal statement, and it treats art. 9(2)(a) as the only way out. Art. 9(2) has other exceptions, and the test cannot see which one, if any, the site relies on. The sentence "This point is with a lawyer for review" is about CortIQ's internal process and weakens the note. `PREVIEW_NOTE` already covers the legal review.
- `UNCONFIRMED_NOTE` gives the wrong reason on rows triggered only by an event name. In `observation-classes.ts` (lines 199–204), a GA4 `en` hit on a page that is not sensitive creates an unconfirmed `sensitive_transfer` whose category comes from the event. `OwnerRiskSection` then renders `UNCONFIRMED_NOTE`, which says a term in the page's "address, title or heading" matched. That is false for these rows. The note also points the owner to Setup → Sensitive pages, but no suggestion row exists there for a match in an event name alone.
- `EVENT_NOTE` uses the phrase "sensitive term", which describes the word rather than the observation. It also does not say who does not store the name.

**2. The interim wording for L14 (unconfirmed suggestions) and L15 (accept state): change required.**
- L14: showing "Very high (unconfirmed — review)" to the owner only, and only on test sites, is a defensible interim. The condition is that the note says three things: the only basis is a word match, a word match does not show what the page is about, and the level assumes the match is right. The current text does not say the second or third point.
- L15: see point 1. The replacement below describes what the test cannot see and draws no legal conclusion.

**3. The art. 9 category labels match art. 9(1): change required.**
- Art. 9(1) covers "biometric data for the purpose of uniquely identifying a natural person". It does not cover all biometric data, so the label "Biometric data" is too broad.
- Art. 9(1) says "data concerning health". The label "Health" alone reads as a topic, not a data category.
- These labels match art. 9(1) and can stay: racial or ethnic origin, political opinions, religious or philosophical beliefs, trade union membership, genetic data, and sex life or sexual orientation.

**4. Nothing implies that CortIQ determines that a site processes special categories of data: OK within owner-copy.ts, with suggestions below.** The heading says "may be sensitive", the suggestions are called suggestions, and the industry preset is the owner's own choice.

### Required changes (owner-copy.ts only)

`UNCONFIRMED_NOTE`
```
'Unconfirmed. CortIQ\'s only basis is that a word in the page address, title, heading or an event name matched CortIQ\'s art. 9 term list. A word match does not show what the page or event is about. The level is shown as if the match were right. If the page is listed under Setup → Sensitive pages, confirm or reject it there.'
```

`ACCEPT_STATE_NOTE`
```
'Seen after the test browser accepted all categories in the banner. CortIQ does not lower this level after acceptance: the test cannot tell whether that choice meets the requirements for explicit consent in GDPR art. 9(2)(a), or whether the site relies on another exception in art. 9(2).'
```

`EVENT_NOTE`
```
"An event name in this request contained a word from CortIQ's art. 9 term list. CortIQ does not store the event name."
```

`ART9_LABEL.biometric_data`
```
'Biometric data for uniquely identifying a person'
```

`ART9_LABEL.health`
```
'Data concerning health'
```

### Suggestions (outside the required scope)
1. **`OwnerRiskSection.tsx`, header suffix.** The suffix `' (confirmed)'` can be read as CortIQ confirming the category. Use `' (confirmed by you)'` instead. This touches point 4.
2. **`OwnerRiskSection.tsx`, unconfirmed note.** Render `UNCONFIRMED_NOTE` only when the row is unconfirmed. A separate short constant for event-only rows would make the text exact without the "if listed" clause.
3. **`OwnerRiskSection.tsx`, level text.** Line 19 hard-codes `' (unconfirmed — review)'`. Use `levelText()` from risk.ts so the wording has one source. Consider "(unconfirmed suggestion — review)", which helps with L14.
4. **`CLASS_TEXT.sensitive_transfer` in risk.ts.** The text describes the page address or title being sent. On event-only rows, the trigger is the event name. Add an event variant, or say "the address, title or an event name".
5. **`RISK_DISCLAIMER` in the owner view.** "Anyone can run this check on any site; the site owner may not have reviewed this report" does not fit a view that only the owner sees. Add an `OWNER_RISK_DISCLAIMER` to owner-copy.ts that also states that sensitivity rests on word matching and the owner's own decisions.
6. **`SensitivePagesSetting.tsx`, "Suggested by CortIQ".** Add one line: "A word match is not a finding about the page. Only you can judge what the page is about."
7. **`OWNER_RISK_HEADING`, optional.** Consider "pages that may concern special categories of personal data". "Sensitive" is not the GDPR term.
8. **`ART9_LABEL.sex_life_orientation`, optional.** For symmetry with the health label, consider 'Data concerning sex life or sexual orientation'.
9. **L16.** The "accept all" logic and the event-name rule do not change L16. The test-site gate in `privacy_risk_enabled()` must stay until all three lawyer answers are in.

