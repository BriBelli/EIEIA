---
name: Image reference pair review
overview: Independent review of Claude Code commit 92ae905 and the Image section. The family-portrait bug is real. The commit fixes several plumbing holes but does not make every model actually use likeness references. No code in this pass — observations, per-model truth, remaining defects, and the next implementation slices for a second review.
todos:
  - id: truth-table
    content: Lock a per-model truth table (API vs adapter vs planner vs UI) as the shared source of truth
    status: pending
  - id: silent-fail
    content: Eliminate silent reference drops (failed blob fetch, Recraft style POST fail → text-only, Ideogram style fallback)
    status: pending
  - id: general-fallback
    content: Untagged refs must not land in Gemini object-before-character, and the legend must name people not objects
    status: pending
  - id: recraft-honest
    content: Decide Recraft path — skip vs style_id vs imageToImage — and implement the chosen path without silent text-only
    status: pending
  - id: ideogram-honest
    content: Ideogram 1-character cap — skip or clamp with a pre-spend warning when more than one identity is attached
    status: pending
  - id: fan-ui
    content: Builder attach cap and notices must be per-model in a fan, not one global 'up to N'
    status: pending
  - id: contract-tests
    content: Adapter contract tests on the actual request body (params, counts, field names) plus a live visual re-run of the family set
    status: pending
isProject: false
---

# Image section — pair review of 92ae905 (no code this pass)

## Why

Brian’s Thanksgiving family run (4 photo refs, 5 models) produced cartoon families that do not look like the people or the dog. Recraft and Ideogram in particular were not using the photos as likeness. Claude Code committed `92ae905` claiming this is fixed. This review checks that claim against the adapters, the planner, the UI screenshot, and Recraft/Ideogram’s real APIs.

**Verdict:** the diagnosis was right; the commit is a partial plumbing fix; the product still cannot honor a multi-person likeness on every model in the fan. Tests going green (423/423) did not catch that.

## What Brian saw (screenshot, Nov 26 ~7:30pm)

- Four untagged family photos attached; “Attach — up to 10”.
- Agent notices: Recraft “no per-role split”; Ideogram “no channel for a general reference”; Grok “3 source images — slot full”; GPT flat-pool notes; Gemini object-pool notes; Gemini quota empty.
- Grid is generic cartoon Thanksgiving groups. GPT tiles in the agent header look like two blonde women, not dad / daughter / mom / Westie.

Those Recraft/Ideogram notice strings **do not exist in current `reference-planning.ts`**. Current code would say Ideogram “accepts 1 character reference” and would **skip Recraft** (`ref_unusable`) instead of rendering it. So the screenshot is either a stale Next process / old gallery, or live-catalog slots from before the adapter-param filter. Either way: do not treat 92ae905 as visually verified in the studio UI.

Claude’s later e2e ($0.19) reported GPT+Grok likeness, Ideogram 1 face, Recraft skipped, Gemini 429. That log matches **current** code. The images themselves were not independently judged in this review.

## What 92ae905 actually fixed (keep)

These are real bugs and the patches are pointed at the right layer:

1. **Coordinator plans against the live catalog** (`live.get(id) ?? getModel(id)`), same records Gate 1 ranked. Before, Gate 1 used live slots and the coordinator used the seed — they disagreed about what a model accepts.
2. **`ADAPTER_PARAMS`** drops researched channels the adapter never sends (Ideogram remix `image`, Recraft `image_url` i2i). Planning those was planning into the void.
3. **Untagged Ideogram refs → `character_reference_images`**, not style. The old path put faces in the palette channel.
4. **Recraft untagged refs → skip with a reason** instead of a paid text-only portrait.
5. **`/api/media/...` refs resolve server-side** (`resolveOwnMedia` + `fetchAsBlob`). Relative paths were silently dropped.
6. **`slotted` reaches Ideogram** (character vs style param). OpenAI/Gemini/xAI/FLUX get a prompt legend when roles are not all `general`.
7. **Error detail** (OpenAI transport, Gemini quota) is no longer stripped before the tile.

## Per-model truth (API vs what we send)

| Model | Provider can actually do | Adapter sends today | Planner after 92ae905 | Family-of-4 likeness |
|---|---|---|---|---|
| **GPT Image 1.5** | `/v1/images/edits`, up to 16 images as `image[]` | Yes, `image[]` + legend | All 4 in the flat pool | **Can work** if blobs load |
| **Grok Imagine 2.0** | `/v1/images/edits` JSON, **max 3** `{url,type}` | Yes, first 3 | 3 planned, 1 dropped with notice | **Partial** (drops 1 person) |
| **Gemini 3 Pro** | One `contents[].inlineData` list; “pools” are prompt semantics, 14 cap | Yes, flat list + legend | Untagged refs fill **object** first (see bug) | **Can work**, quota is billing; legend currently calls them objects |
| **Ideogram 3.0** | Generate: **1** `character_reference_images` + **3** `style_reference_images`. No 4-face channel | Sends those two params | 1 character, 3 dropped | **Cannot** hold a family. Clamp ≠ success |
| **Recraft V4.1** | (a) style via `POST /v1/styles` then `style_id`, or style refs on generate; (b) **one** image `POST /v1/images/imageToImage` (composition/strength, not 4 identities). **No character channel** | Style path only. Create-style uses `style=any`, **omits `model=recraftv4_styles`**. If style POST fails → generates **text-only with no error** | Untagged → skip. Style-tagged → planned | **Cannot** do 4-person likeness. Skip is honest; silent text-only on style failure is not |

FLUX (Replicate) is not in this fan; it does have a real 8-image `input_images` path.

## Remaining defects (ranked)

### P0 — still ships a picture that ignored the photos

1. **Recraft `styleIdFor` failure is silent.** Non-OK or throw → `undefined` → `/v1/images/generations` with prompt only. Gate 1 thought the model would use the refs. Same user-visible bug as before, now only on the Style-tagged path.
2. **Adapters skip a failed `fetchAsBlob` with `continue`.** Planner counted the ref as sent. Ideogram/OpenAI can POST with **zero** images and still bill. No notice.
3. **Ideogram fallback if `slotted` is missing:** every ref becomes `style_reference_images`. Coordinator usually passes `slotted`, but any direct executor call (scripts, a future path) recreates the original face-as-palette bug.

### P0 — planner fights its own comment (Gemini)

`FALLBACK.general` is `['general', 'object', 'subject', 'character']`. The file comment says untagged refs are usually a person/pet **to keep**, so they may take a character slot.

Gemini Pro has **no `general` slot**. Four untagged family photos therefore fill **object** (max 10) and never character. `referenceLegend` then tells Gemini they are “an object to reproduce faithfully”. That is the opposite of likeness.

Ideogram has no object slot, so the same untagged refs correctly reach character. Behavior is model-dependent in a way the comment did not intend.

### P1 — product honesty vs “make every model work”

Brian asked for all models to use the references. APIs do not allow that equally:

- **Do not implement Recraft i2i as a fake likeness path.** One `image` + `strength` restyles a single plate. It will not reconstruct dad+daughter+mom+dog from four headshots. If Recraft stays in a likeness fan, skip it (current Gate 1) and say so **in the picker before Render**, not only in the agent log after spend.
- **Do not treat Ideogram’s 1 character slot as “using the references.”** Sending mom and dropping the other three is why the grid looks like a random cartoon family. Same pre-spend skip/warn when attached identity-like refs > 1.
- Recraft style **does** work for mood boards. Wire it correctly (`model=recraftv4_styles` on create-style, or attach style refs on generate as Recraft’s docs now allow) and **fail the model** if style creation fails — never fall through to text-only.

### P1 — UI still lies about capacity

- Builder shows **one** `Attach — up to N` from the consulted primary (`factsForModel.maxReferenceImages`), not the fan. Screenshot “up to 10” is not GPT’s 16, not Grok’s 3, not Ideogram’s 1+3.
- `factsForModel` uses seed `maxReferenceImages`, not `referenceCapacity()` after `ADAPTER_PARAMS`. Recraft seed is still `maxReferenceImages: 1` while the style slot is 10.
- Slot `notes` dump into the agent as equal-weight notices (“Flat pool… no per-role split”) next to “4 references not sent”. Users cannot tell which line is a failure.
- Comments say notices are “before spending.” They are emitted **inside `runModel` as the HTTP call starts**. Only Gate 1 skip is actually pre-spend.

### P2 — live catalog can undo the fix

`composeCatalog` overlays researched `inputSlots` onto the seed. `ADAPTER_PARAMS` is a denylist band-aid. The research prompt still asks for every documented channel, including endpoints we do not call. A medium-confidence Recraft card can reintroduce `image_url` / remix slots; if someone edits `ADAPTER_PARAMS` later, the void-planning bug returns.

Adapter-owned params should be the floor. Research may annotate max/notes; it must not add params the adapter does not send.

### P2 — proof gap

- New tests are planner/router unit tests on **seed** (or hand-built live-shaped objects). Nothing asserts Recraft FormData field names, Ideogram param names on the wire, OpenAI `image[]`, or xAI `images: [{url,type}]`.
- No test that Gemini untagged refs are labeled as characters/people.
- Claude’s live e2e is the right kind of proof; it is not checked in, not repeatable from the repo, and the studio screenshot still shows the old failure mode.

## What not to do

- Do not add another planner fallback layer, a judge model, or best-of-N to “fix likeness.” The failure is **wrong or missing bytes on the wire**, then honest product limits.
- Do not route family likeness through Recraft or Ideogram and hope the prompt carries it.
- Do not claim tsc/eslint/423 tests as evidence that references work. Perceive the rendered tiles against the four photos.

## Implementation slices (for the next pass — then re-review)

### Slice A — Contract + silent-fail (correctness)

Engine only. No new models.

- If planned refs > 0 and every blob fails → `model_error`, do not generate.
- Recraft: if style refs were planned and `styleIdFor` fails → `model_error` with Recraft’s body, no text-only tile.
- Recraft create-style: send `model=recraftv4_styles` (docs). Optionally attach style refs on generate instead of a two-step id.
- Delete Ideogram’s “no slotted → all style” fallback; require `slotted` or send nothing.
- Tests: mock `fetch`, assert request URL + param names + image counts per adapter.

### Slice B — Planner intent

- `FALLBACK.general`: prefer `character`/`subject` before `object`/`style` (match the comment).
- `referenceLegend`: untagged identity-like refs say they are people/subjects to keep, never objects, unless the user tagged Object.
- Align `maxReferenceImages` on Recraft with adapter-true capacity (style 10, likeness 0).
- Research overlay cannot introduce params absent from `ADAPTER_PARAMS`.

### Slice C — Fan honesty (UI + Gate 1)

- Per-model chip: “GPT 4/4 · Grok 3/4 · Ideogram skip (1 face) · Recraft skip (style only) · Gemini 4/4” **before Render**.
- Gate 1 already skips Recraft untagged; add the same for Ideogram when identity refs > 1 **or** keep Ideogram but make the skip/clamp a picker-level choice, not a surprise tile.
- Notices: failures vs capacity vs doc notes as three tones, not one list.

### Slice D — Visual proof

- Repeat the four-hash family e2e against GPT, Grok, Ideogram, Recraft, Gemini.
- Pass only if GPT and Grok hold bald dad / bow / Westie; Recraft is skipped or style-only as designed; Ideogram is skipped or clearly 1-face; Gemini either tiles with likeness or fails with Google’s quota sentence (no retry storm).
- Restart the studio server before judging the UI; do not score a stale gallery.

## Pair protocol (this agent ↔ Claude Code)

1. Claude Code reviews **this** plan against the same files (`reference-planning.ts`, `coordinator.ts`, `routing.ts`, adapters, `BuilderPanel`, `live-catalog`) and marks agree / disagree / missed with file:line.
2. We do **not** merge Slice C UI until Slice A wire contracts are green.
3. One slice per PR. Visual e2e on Slice A+B before UI chrome.
4. Disagreements on Recraft i2i or Ideogram skip stay in the plan until Brian picks — those are product, not plumbing.

## Out of scope

Video (already improved). Gemini billing. New providers. Reference Profiles (`docs/pr-plan/REFERENCE-PROFILE.md`). Prompt-formula / builder copy except the attach-cap lie.

## Verify (when we implement)

- `npx tsc --noEmit` and adapter contract tests (new).
- Live family e2e, images inspected, not log-inspected.
- Studio Image tab: attach 4 untagged photos, 5-model manual fan, read the **pre-render** per-model line, then compare tiles to the four refs.
