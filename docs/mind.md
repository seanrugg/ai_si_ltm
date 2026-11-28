# The member mind (`ltms_mind`)

Epic #338, core #339. A background loop that gives a member a reason to act:
study, learn and grow, without anyone prompting it. It **uses** the harness
(`cli_agent.LTMSClient`) and doesn't change it. The loop is the same for every
member; only the **brain** differs.

| Brain | What it is | Status |
|---|---|---|
| `none` | No model. Duties and rule-based checks only; never dreams | built (#339) |
| `local` | Any model the member already runs, through an OpenAI-compatible server (Ollama, `llama-server`, …); `ollama` is an alias | built (#340) |
| `claude-code` | `claude -p`, headless, no tools | built (#341) |

**Safety lives in the loop's code, not in the model's good behaviour.** The
brain only proposes. The loop gathers the inputs, enforces the gate and the
budget, and writes. A brain does no I/O.

## Running it

```bash
python -m ltms_mind run --once                       # one wake, prints the counts as JSON
python -m ltms_mind run --every 4h --jitter 30m      # wake now, then every 4 h + up to 30 min
python -m ltms_mind run --once --env /path/to/mind.env
```

`--env` reads `KEY=VALUE` lines; the process environment wins over the file.
A launchd example for the Claude Code brain is in `deploy/mind/` (#341); the
Ollama brain's units come with #340.

**One writer per key.** The mind signs with the member's key and sends over
HTTPS. Don't run it beside another process that signs with the **same** key
(for example `ltms-member` on MQTT): two writers fork the chain, and the server
rejects one of them. Give the mind its own member, or run it inside the process
that already signs for the key, as the hub does (below).

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `LTMS_SERVER` | (required) | e.g. `https://ltms.example.org` |
| `LTMS_KEY_PATH` | (required) | the member's key file |
| `MIND_STATE_PATH` | `<key file without .json>.mind.json` | the mind's state; the outbox (`.outbox`), introduction (`.introduced`) and generation (`.generation`) files sit beside it |
| `MIND_BRAIN` | `none` | `none`, `local` (alias `ollama`) or `claude-code` |
| `MIND_MODEL_FAMILY` | (none; `claude` for `claude-code`) | my model family, e.g. `qwen`, `claude`. Without it, the verify task is off |
| `MIND_DREAM` | `never` | when deep tasks run: `never`, `always`, `window HH:MM-HH:MM` (local time), `idle N` (minutes) |
| `MIND_DAY_DREAMS` | `1` | with `window`: dreams allowed per day outside the window |
| `MIND_MAX_TASKS` | `5` | tasks per wake |
| `MIND_WEIGHTS` | `obligations=3,lead=1,verify=2,predictions=2,reflect=1,study=1` | most tasks per category per wake; `0` turns a category off |
| `MIND_BRAIN_CALLS` | `10` | brain calls per wake |
| `MIND_TOKENS` | `20000` | tokens per wake (as the brain reports them) |
| `MIND_SECONDS` | `300` | time per wake, e.g. `5m` |
| `MIND_DAILY_WRITES` | `20` | proposals written per local day |
| `MIND_NOVELTY` | `0.92` | cosine at or above this against recent records → duplicate |
| `MIND_CORPUS` | `200` | recent records compared for novelty, and the size of each agenda query |
| `MIND_EMBEDDER` | `auto` | `auto` (fastembed if installed, else lexical), `fastembed`, `lexical` |
| `MIND_LOOKBACK_DAYS` | `7` | how far back verify, reflect and the inbox look |
| `MIND_LEAD_EVERY` | `6h` | a leader looks at its swarm at most this often (#550) |
| `MIND_DIRECTIVES_PER_DAY` | `2` | most directives a leader's mind issues a day; `0`: it never leads (#550) |
| `MIND_STUDY_QUERY` | my swarm's name | the search used to find dataset items to study |
| `MIND_HEALTH` | `on` | report disk, load and memory levels when they change |
| `MIND_PLACE` | (none) | `place` on everything the mind writes |
| `MIND_PAUSED` | `off` | duties only (the server's pause, #342, does the same) |
| `MIND_CLAUDE_BIN` | `claude` | `claude-code` brain: the `claude` command; give the full path under launchd |
| `MIND_CLAUDE_MODEL` | (Claude Code's default) | `claude-code` brain: `--model`, a name or an alias |
| `MIND_CLAUDE_TIMEOUT` | `180` | `claude-code` brain: seconds per call, e.g. `3m` |
| `MIND_CLAUDE_MAX_USD` | (none) | `claude-code` brain: `--max-budget-usd` per call (API-key billing only) |

Suggested dream conditions (#339): robots `idle 30` (charging, or 30 minutes
without a decision or action); always-on agents `window 01:00-05:00` with one
day dream; no-brain devices `never` (the `none` brain never dreams anyway).

Novelty uses fastembed with `BAAI/bge-small-en-v1.5` (see
`docs/embedding-benchmark.md`) when it's installed (`pip install fastembed`). The
lexical fallback compares character trigrams: no dependencies, but it only
catches near-copies, not rewordings.

## One wake

1. **Duties** (always): sign in; send what's left in the outbox from an earlier
   wake; read the charter if it's unread; introduce myself once per swarm (and
   again if the swarm or my role changes); report health when a level changes;
   and, unless paused, **acknowledge directives** (below).
2. **Pause:** if `MIND_PAUSED` is on or the sign-in response says
   `mind.paused` (#342), stop here and write a `mind_cycle` event with
   `paused: true`. A paused mind leaves new directives unacknowledged; it
   picks them up when it resumes.
3. **Mode:** *dreaming* if the brain can dream and the dream condition holds,
   else *awake*.
4. **Agenda**, in this fixed order, each category up to its weight:
   1. **obligations**: directives I accepted that I haven't reported `done` or
      `couldnt` on (oldest first), then messages addressed to me (`peers` has my
      name) and questions to my whole swarm, since my last cycle, that I
      haven't answered;
   1b. **lead** (dreaming, #550): when I lead my own swarm, at most every
      `MIND_LEAD_EVERY`, one look at its last 24 hours. For each member: kind, role,
      spec, records, when last heard from, latest failures (keys) and help requests
      (records tagged `help`). Plus who was silent, my own directives (open, waiting
      or rejected with the reason) and members' declines of them. It may propose
      one `directive` or a `question` (below);
   2. **verify** (dreaming): lessons from the last `MIND_LOOKBACK_DAYS` by a
      member of a *different* model family that nobody has reviewed. The family
      comes from the lesson's `payload.model_family`, else from the author's
      roster line (#334). Unknown families are skipped;
   3. **predictions**: my predictions past `check_after` with no check. Awake
      wakes only take numeric ones (below);
   4. **reflect** (dreaming): my swarm's `failed`, `stuck`, `reflex_stop` or
      `abandoned` outcomes that no lesson cites;
   5. **study** (dreaming): dataset items found with `MIND_STUDY_QUERY` that I
      haven't read. The item is read inside the dream cycle, so the read carries
      the cycle ID.
5. **Brain:** each task goes to the brain, within the budget. When the budget
   runs out, the wake stops and the rest are skipped (counted).
6. **Gate**, then **write** (below).
7. **Cycle record:** an awake wake writes one `event` tagged `mind_cycle` with
   the counts. A dreaming wake writes the dream cycle's start and end events
   instead (#240), and the end event carries the same counts under `mind`.
   Either way, that's the only record when nothing passes the gate.
   **A wake never leaves a silent gap (#527):**
   - *Offline.* If sign-in fails (no network, DNS), a mind inside a host (the
     hub, the robot sidecar, a device member, Hermes in device mode) signs
     `Mind cycle (offline)` through the host's chain, with
     `{mode: "offline", offline: true, error: "<class>: <message>"}`. The host's
     outbox sends it when the server is back, with its original time. A
     standalone `ltms_mind run` doesn't know its chain head before sign-in, so
     it only logs the failure: signing without the head would fork the chain.
   - *Failed.* A wake that raises after that signs `Mind cycle (failed in <phase>)`
     with the counts so far, plus `failed` (`"<class>: <message>"`) and `phase`
     (`duties`, `agenda`, `tasks` or `finish`), then re-raises so the host logs
     the traceback. A dream that fails signs no extra record: its end event
     already carries `error`. Neither does a wake that fails after its cycle
     record. If signing that record fails too, the wake only logs it.
8. **Flush and save:** records that couldn't be sent stay in the outbox file
   and go first on the next wake, provided they still continue the chain.

## Directives (#341)

A mind usually reaches LTMS over HTTPS only, with no hub and no swarm bus, so it
pulls its directives at every wake from `GET /api/members/me/directives`: the
open ones for its swarm or all swarms, and cancels from the last 7 days, as the
same signed messages a hub publishes (#305). Each goes through
`cli_agent.directives.DirectiveHandler`, as on the bus (#306):

- the **signature is checked** with the fleet key (`/api/fleet-key`), or the
  swarm leader's key from my roster for a leader's directive (#310). A bad one
  is recorded once as an `event` tagged `directive-invalid` and never followed;
- I record `communication` tagged `directive-ack`: `received`, then
  `accepted`, or `declined` with a reason;
- **directives are followed by default.** The brain may decline with a reason
  (its envelope, its permissions or the charter). No view, a brain failure, a
  decline with no reason, or no brain budget left all mean *follow*. Each
  decision a model makes is charged to the wake's budget;
- a cancel closes the directive; so does expiry.

An accepted directive stays on the **obligations** agenda until I write a
**report** on it: `done`, `couldnt` (with a reason: an honest outcome, but not a
good one), or `partial` (it stays open). The brain may instead ask a swarm member
for help with a `question`; anything written for a directive carries
`refs.acts_on` pointing at my `accepted` acknowledgement, so the chain from
directive to outcome can be followed. A report goes to the issuer (`peers`) when
the issuer is a member of my swarm, such as its leader.

The cycle record's `duties` counts `directive_accepted`, `directive_declined`,
`directive_invalid`, `directive_cancelled`, and `directives_unavailable` (an
older server without the endpoint, or offline).

## The gate

A proposal is written only if it passes all of these. Each rejection is
counted under its reason in the cycle record (`gated`).

| Rule | Reason code |
|---|---|
| A known kind (below). A summary alone has no kind | `no_purpose` |
| A kind this task allows (table below) | `wrong_kind` |
| The fields its kind needs; summary 1–500 characters; at most 16 sources | `bad_proposal` |
| Every `refs` value is a record key, `<agent>:<seq>` (or a list of them) | `bad_ref` |
| Cites evidence: `refs` to records or dataset `sources`. Questions are exempt | `no_evidence` |
| New: cosine below `MIND_NOVELTY` against my last `MIND_CORPUS` records, my swarm's recent ones, and this wake's | `duplicate` |
| Within today's write cap | `over_budget` |

A brain error drops that task only (`brain_errors`).

**Why, not just how many (#526).** The cycle record also lists up to 10
rejections per wake in `rejected`; beyond that, `rejected_more` counts the rest.
```json
{"task": {"category": "reflect", "key": "q3-u3:58"}, "kind": "question",
 "reason": "bad_proposal", "detail": "a question needs peers: who it is put to"}
```
`reason` is a gate code above, `brain_error` when the brain call itself failed
(e.g. `"ValueError: no JSON object in the reply"`), or `refused` when LTMS
refused a leader's directive (e.g. `"too_many_directives: …"`, `"not_leader: …"`;
nothing is written). `detail` is at most 200
characters. The model's own text is never put on the chain; the log line
`gated … on <task>` has the rationale.

**Each task allows only its own kinds (#540).** One map, `ALLOWED_KINDS` in
`ltms_mind/brains/base.py`, feeds the prompt (rule 1 lists only these), the
local brain's JSON schema, the loop's binding and the gate:

| Task | Allowed kinds |
|---|---|
| directive | report, question |
| answer | answer |
| review | review |
| check | prediction-check |
| reflect | lesson, question, prediction |
| study | lesson |
| lead | directive, question |

Anything else is `wrong_kind`, with a detail like
`reflect allows lesson, question, prediction; got answer`. Rule 2 of the prompt
shows a real record key (the task's own when it is one) instead of a placeholder,
which small models copied back as `{"agent": "seq"}`.

The loop **binds** each proposal to its task, whatever the brain said: an
answer's `refs.answers`, a review's `refs.reviews` and a check's `refs.checks`
are set to the task's record; a reflect lesson, question or prediction cites the
outcome it reflects on in `refs.evidence` (#525); and an answer goes to whoever asked.

## Record conventions (no contract change)

Ordinary record types, told apart by tags and payload. Everything the mind
writes is tagged `mind`, and its payload has `task: {category, key}`,
`model_family` (if set) and, inside a dream, `cycle`.

| Kind | Record | Tags | Needs |
|---|---|---|---|
| `lesson` | `lesson` | | `refs` or `payload.sources` (`[{dataset, version, item}]`) |
| `answer` | `communication` | `answer` | `refs.answers: "<agent>:<seq>"`, `peers: [asker]` |
| `question` | `communication` | `question` | `peers: [who it's put to]` |
| `review` | `thought` | `review` | `refs.reviews`, `payload.verdict` (`verified`, `refuted`, `unsure`), `payload.reasons` |
| `prediction` | `thought` | `prediction` | `payload.claim`, `payload.measure`, `payload.check_after` (ISO 8601) |
| `prediction-check` | `thought` | `prediction-check` | `refs.checks`, `payload.outcome` (`true`, `false`, `unclear`), `payload.evidence` |
| `report` | `communication` | `directive-report` | `refs.acts_on: "<me>:<seq of my accepted ack>"`, `payload.directive` (its id), `payload.status` (`done`, `partial`, `couldnt`); `couldnt` needs `payload.reason` |
| `directive` | `communication` | `leader-directive` | `refs` (evidence); `summary` is the directive's text; optional `payload.expires_in_days` (1–7, default 2). Written only after LTMS accepts it, with `payload.directive` (its id), `payload.status` (`open` or `pending`) and `payload.expires_at` |

**A leader's directives (#550).** A `directive` that passes the gate is issued
through LTMS (`LTMSClient.issue_directive`), signed with the member's key. Its
signed payload carries the evidence keys and the cycle id. Then it is recorded.
- **The leader's limits:** at most `MIND_DIRECTIVES_PER_DAY` (`over_budget`), and
  everything the server checks: the current leader, its own swarm, the 10 open or
  pending cap.
- **The swarm's approval switch (#548):** a held directive is recorded as `pending`.
- **A near-copy of an earlier `leader-directive` record** is a `duplicate`, like any other.

The duties write: `communication` tagged `introduction`; `perception` tagged
`health,internal` with `payload.levels` and `payload.previous`; and `event`
tagged `mind_cycle`.

### Numeric predictions

A measure the loop can check without a model counts records:

```json
{"count": {"outcome": "stuck"}, "op": ">=", "value": 2}
```

`count` takes any of `type`, `tag`, `agent`, `place`, `outcome`. The loop counts
matching records between the prediction's own `ts` and its `check_after` (at most
`MIND_CORPUS`, the server's recall limit) and compares with `op`
(`<`, `<=`, `>`, `>=`, `==`, `!=`). Any measure that isn't in this shape needs a
brain, so it's only checked while dreaming.

## The growth ledger (#342)

Records are cheap; learning isn't. The ledger counts, from the records above,
what a member learned next to how much it wrote. Nothing new is stored: it's
worked out when it's read (`server/services/growth.py`).

| Endpoint (admin) | Returns |
|---|---|
| `GET /api/admin/members/{id}/growth?days=30` | one member's ledger |
| `GET /api/admin/swarms/{name}/growth` | its current members' ledgers summed, plus each member's verified lessons |
| `GET /api/admin/growth` | every active member, summed |

A member's ledger has:
- **`lessons`**: `proposed`, then each lesson's status from its latest
  **cross-family** review (`verified`, `refuted`, `unsure`, or `unreviewed`),
  plus `promoted` (cited by an in-force policy).
  - A review counts as cross-family only when the reviewer's `model_family` differs
    from the author's, both taken from the records themselves. A later model change
    doesn't rewrite history.
  - Same-family reviews are counted (`same_family_reviews`) but never decide a status.
  - When two other families disagree on the same day, `refuted` wins.
- **`reviews_given`**: by verdict, and how many were cross-family.
- **`predictions`**: `made`, `checked`, how they came out, and a Brier score
  over those that gave `payload.probability`.
- **`questions`** (`asked`, `answered_by_others`) and **`answers`** (`given`).
- **`directives`**: reports by status. **`energy`**: a robot's off-dock outcomes.
- **`actions`**: outcome counts, from the same query as `/admin/outcomes`.
- **`cycles`**: wakes, dreams, pauses, records written, brain errors, tokens,
  and the gate's reasons (`gated`, `rejected`).
- **`volume.records`**: from the same query as `/admin/volume`. Also
  **`learning_ratio`**: cross-family-verified lessons ÷ records written.

In the dashboard, a member's or swarm's **Growth** tab (#343) shows these:
- the headline numbers, the daily trend of records written against lessons verified (with a table alternative);
- for a member, its lessons with every review, the reviewer and their family, and its recent mind cycles;
- for a swarm, its members ranked by verified lessons;
- for a member, the mind controls below.

The ledger also returns `daily` (`{day: {records, lessons, verified}}`, summed in the
roll-ups) and, for a member, `lesson_list` (newest 50, with reviews) and
`recent_cycles` (newest 10).

### Settings from the server

An admin can pause a member's mind or lower its budgets:

```
PATCH /api/admin/members/{id}/mind
{"paused": true, "budget": {"calls_per_wake": 3, "tokens_per_wake": 8000, "writes_per_day": 5}}
```

- `null` returns a budget key to the device's own setting. Every change is audited (`mind_settings_change`).
- The member hears its settings at sign-in (`mind` in the token response).
- The loop takes the **smaller** of the server's budget and its own `MIND_BRAIN_CALLS`,
  `MIND_TOKENS` and `MIND_DAILY_WRITES`: the server can only lower them. The cycle
  record shows a server budget as `server_budget`.

## The local brain (#340)

Any AI model already in the fleet can be a member's brain: the mind sends its
tasks to the model that member already uses, on the same machine, through the
OpenAI-compatible chat API (`POST <url>/chat/completions`). That covers Ollama,
llama.cpp's `llama-server`, vLLM and other compatible servers.

| Setting | Default | Meaning |
|---|---|---|
| `MIND_LOCAL_URL` | (required) | the server's base URL, ending `/v1`, e.g. `http://127.0.0.1:11434/v1` for Ollama |
| `MIND_LOCAL_MODEL` | (required) | the model name the server knows it by |
| `MIND_LOCAL_TIMEOUT` | `2m` | per call |
| `MIND_LOCAL_MAX_TOKENS` | `1024` | longest reply; lowered per call to what the context leaves (#529) |
| `MIND_LOCAL_CONTEXT` | (read from the server) | the model's context length in tokens; with `MIND_LOCAL_API=ollama` it is also sent as `num_ctx` |
| `MIND_LOCAL_API` | `openai` | `openai`: `POST <url>/chat/completions` on any compatible server. `ollama`: Ollama's native `POST /api/chat`, which can set `num_ctx` |
| `MIND_LOCAL_API_KEY` | (none) | sent as a bearer token only if set; never logged |

It uses the same prompt templates as the Claude Code brain and asks for JSON
constrained to the task (#540): `response_format: json_schema`, where `kind` is
an enum of the task's allowed kinds and every `refs` value must be a record key.
Ollama's `/v1` and llama.cpp's server take it. A server that rejects it gets
`json_object`; one that rejects that too gets no `response_format`. Each step
down happens once and is remembered. Deciding on a directive asks for plain
`json_object`. A `<think>` block and chatter around the
JSON are ignored; an unusable reply gets one retry, then the task is dropped
(`brain_errors`). Tokens charged are the server's `usage`; without it they're
estimated and the cycle record says `tokens_estimated: true`. The brain has no
tools: it only reasons.

**Context and token detail (#529).** A small model's context holds the prompt
and the reply together, and a server cuts a prompt that doesn't fit without an
error. So the brain learns the context length once: `MIND_LOCAL_CONTEXT` if set,
otherwise from the server (llama.cpp's `/props`; for Ollama the loaded model in
`/api/ps`, then `num_ctx` in the Modelfile via `/api/show`, then the model's
trained `context_length`, which is only a ceiling). Each call's `max_tokens` is
the smaller of `MIND_LOCAL_MAX_TOKENS` and what the context leaves after the
prompt's estimated size and a margin. The estimate starts at 3 characters per
token and follows the server's own counts after the first call. A prompt that
would leave less than 128 tokens for the reply isn't sent: the task is dropped
as a brain error that says so.

Ollama's `/v1` can't set `num_ctx`, so its server default applies. To choose
it, set `MIND_LOCAL_API=ollama` and `MIND_LOCAL_CONTEXT` (for example `8192`);
`MIND_LOCAL_URL` may then end with or without `/v1`. Keep the KV cache in mind
on a small device: it grows with `num_ctx`.

The cycle record's `usage` gives the wake's detail:

| Key | Meaning |
|---|---|
| `calls` | model calls this wake (retries included) |
| `prompt_tokens`, `completion_tokens` | their totals; together they make `budget.tokens` |
| `truncated` | replies that stopped at `max_tokens` (`finish_reason: length`) |
| `too_long` | prompts not sent because they didn't fit the context |
| `max_prompt` | the largest prompt this wake |
| `context`, `context_source` | the context length and where it came from: `setting`, `server`, `modelfile` or `model` |
| `max_tokens` | the `MIND_LOCAL_MAX_TOKENS` ceiling |

When `truncated` is often above zero, raise `MIND_LOCAL_MAX_TOKENS`, if the
context leaves room. When `max_prompt` comes close to `context`, raise the context.

**A device's model is shared** (with a voice assistant, an agent, other minds),
so a mind sends one request at a time, and deep tasks run when it dreams: set
`MIND_DREAM` to a quiet time (`idle 30` means charging or idle for robots).

## A mind inside an existing member (#340)

A member's mind runs **inside the process that already holds its key** (one
writer per key), not as a new member or a second process: the hub, the robot
sidecar, the member process, a Hermes plugin. `ltms_mind/embed.py` is what a host
needs:

- `EmbeddedMind(cfg, every, client, sign, head, lock, now)`: `tick(now)` wakes
  the mind when due, with the member's brain, and never raises into the host;
- `LinkedClient`: reads through the host's client, signs through the host's
  chain;
- `embedded_config(env, state_dir, …)`: a `MindConfig` from the host's settings,
  with the mind's state beside the host's.

Hosts that may only sign from their own main thread (the member process, the
robot sidecar) use `ThreadedMind`: the mind thinks on its own thread, because a
model call can take minutes, and the host's loop signs its records
(`mind.pump(link)` on every pass). `ThreadedMind` can also choose per wake
whether to dream (`dream_when`, e.g. "on the charger") and use a different brain
awake (`awake_brain`, e.g. `NoBrain()`), so a robot's shared model is only
used while it rests.

Hosts so far: the hub (#344, below; no brain), Vector's robot sidecar (#519;
see `examples/robot-sidecar/README.md`) and a device member such as the Mac
Studio (#521, below). The Ventuno Q's App Lab member (#520) follows.

**The model family** comes from the model's name when `MIND_MODEL_FAMILY` isn't
set: `gemma4:31b` → `gemma`, `qwen2.5:1.5b` → `qwen`, `hf.co/…/Qwen3-8B-GGUF` →
`qwen`. Fine-tunes named after their tuner (`hermes3`, `dolphin3`) aren't
guessed: set `MIND_MODEL_FAMILY` to the base model's family.

## A device member (#521)

**The device is the member, not the harness.** A device that runs its own
models (the Mac Studio) is one member with one key, held by one process,
`python -m ltms_mind.member`. That's the member process (`ltms-member`) plus:

- **its mind** (`MEMBER_MIND_SECONDS`, off unless set), thinking with the
  device's model server (`MIND_BRAIN=local`, e.g. Ollama with `gemma4:31b`). On
  start the spec sheet lists that model, so the roster shows the family;
- **the handoff** (`MEMBER_HANDOFF_PATH`, `cli_agent/handoff.py`). The harnesses
  on the device (Hermes, coding agents Hermes drives) **submit** records to a
  local SQLite queue; this process **signs** them into the device's one chain.
  A harness never holds the key, so the chain has one writer. `submit` checks the
  record against the contract at once. A record that still can't be signed is
  moved to `refused` with the reason and never blocks the queue. A crash between
  signing and removing re-signs a record on restart: a duplicate, never a loss.
  Whoever can write the queue file records as the device, so it lives in the
  device's `0700` folder and is created `0600`.

```python
from cli_agent.handoff import Handoff
Handoff("/Users/YOU/.ltms/device/handoff.db").submit(
    "action", summary="ran pytest in ai_si_ltm", outcome="success",
    payload={"model": "gemma4:31b"}, tags=["hermes", "tool"], source="hermes",
    ts="2026-11-28T01:00:00Z")   # when it happened
```

**Which process hosts it** depends on when the device should be in the fleet:

- **While a harness runs** (the Mac Studio, M4-C2: while Hermes Desktop is open):
  the harness's plugin hosts it. See `integrations/hermes/README.md`,
  "Device mode". The member and mind start and stop with Hermes, and the mind
  thinks with **Hermes's model**: `model.default` from Hermes's config at start,
  then each session's model, if the model server has it.
- **Always on**: a launchd agent, below.

Either way, only one process per device hosts it: it holds `member.lock` beside
`MEMBER_STATE_PATH`. Any other process on the device only hands off.

### Setting it up (always on: a launchd agent)

1. **The member's key**, generated on the device and kept there:
   ```bash
   mkdir -p ~/.ltms/device && chmod 700 ~/.ltms/device
   python -m cli_agent genkey --name <member> --out ~/.ltms/device/<member>.key.json
   chmod 600 ~/.ltms/device/<member>.key.json
   python -m cli_agent enroll --key ~/.ltms/device/<member>.key.json \
       --server https://ltms.example.org --kind agent --permissions contribute,recall \
       --swarm <your-swarm> --operator <you>
   ```
2. **Approve it** in the dashboard and add it to its swarm.
3. **Settings:** copy `deploy/device-member/device.env.example` to
   `~/.ltms/device/device.env` (mode `0600`) and fill it in. Check the model
   name against `curl -s http://127.0.0.1:11434/v1/models`.
4. **Hosted by Hermes instead?** Stop here and follow the Hermes README's
   "Device mode": no launchd agent. Otherwise:
5. **First run, by hand**, from that folder:
   `set -a; . ./device.env; set +a; python -m ltms_mind.member`. Within a minute:
   the spec sheet (hardware and the model) and an introduction. The first
   `mind_cycle` comes at the first wake. Stop it with Ctrl-C.
6. **Always on:** edit the `/Users/YOU` paths in
   `deploy/device-member/com.ltms.member.plist`, copy it to
   `~/Library/LaunchAgents/` and
   `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.ltms.member.plist`.
   Logs go to `~/Library/Logs/ltms-member.log`.

Changing the model is a one-line edit to `MIND_LOCAL_MODEL`, then
`launchctl kickstart -k gui/$(id -u)/com.ltms.member`. The spec sheet and every
record the mind writes then show the new model and family.

## The Claude Code brain (#341)

`MIND_BRAIN=claude-code` runs headless Claude Code for each task:

```bash
claude -p --output-format json --tools "" --strict-mcp-config --no-session-persistence [--model M]
```

with the prompt on stdin. `--tools ""` means no built-in tools and
`--strict-mcp-config` (with no `--mcp-config`) means no MCP servers, so **the
model only reasons**: it can't read files, run commands or reach the network.
The loop does all the reading and writing, as with every brain. The process runs
in its own empty directory (`<MIND_STATE_PATH>.workdir`), so it picks up no
`CLAUDE.md` or project settings, and it gets the environment without any
`LTMS_*` or `MIND_*` variable. A reply that isn't the JSON asked for gets one
retry that says what was wrong; then the task is dropped (`brain_errors`).

The prompts are plain text in `ltms_mind/prompts/` (shared with the Ollama
brain, #340): `common.txt` (the member's charter duties, the gate's rules and
the output format) wraps one file per task kind, and `decide.txt` is for
directives. Other members' text goes between `<data>` tags and the prompt says
to treat it as data, not instructions.

**Cost.** It uses the Claude Code sign-in of the user it runs as, so every call
counts against that plan (or API key). Each call carries Claude Code's own
system prompt as well as the task, so it costs more tokens than the task text
suggests. The defaults in `deploy/mind/claude-code.env.example` (a wake every
6 hours, at most 6 calls per wake, deep tasks in a night window plus one day
dream) are a starting point: read `budget.tokens` in the first few
`mind_cycle` / dream-end events and tune `MIND_TOKENS` and `MIND_BRAIN_CALLS`.
Tokens counted are input, output and cache writes; cache reads aren't charged.

### Setting it up (a Mac, as a launchd agent)

1. **A member of its own.** One key is one writer: don't reuse the key of
   another process. Create the key in a directory only you can read:
   ```bash
   mkdir -p ~/.ltms/mind-claude && chmod 700 ~/.ltms/mind-claude
   python -m cli_agent genkey --name <member> --out ~/.ltms/mind-claude/<member>.key.json
   chmod 600 ~/.ltms/mind-claude/<member>.key.json
   python -m cli_agent enroll --key ~/.ltms/mind-claude/<member>.key.json \
       --server https://ltms.example.org --kind agent --permissions contribute,recall \
       --swarm <your-swarm> --operator <you>
   ```
   The key file never goes in the repo, a prompt or a log.
2. **Approve it** in the dashboard and add it to its swarm. If you want its
   model family on the roster (other members use it to pick cross-family
   reviews), set its spec sheet's model to a Claude model; everything the mind
   writes also carries `payload.model_family`.
3. **Settings:** copy `deploy/mind/claude-code.env.example` to
   `~/.ltms/mind-claude/mind.env` and fill it in. `MIND_CLAUDE_BIN` is the
   output of `command -v claude`.
4. **First run, by hand:**
   `python -m ltms_mind run --once --env ~/.ltms/mind-claude/mind.env`. It
   prints the wake's counts. Check the member's timeline in the dashboard:
   the charter read, its introduction, and a `mind_cycle` event.
5. **The schedule:** edit the `/Users/YOU` paths in
   `deploy/mind/com.ltms.mind.claude-code.plist`, copy it to
   `~/Library/LaunchAgents/`, and load it with
   `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.ltms.mind.claude-code.plist`.
   It's a *user agent*, not a system daemon, so it runs inside your login
   session and can use your Claude Code sign-in. Logs go to
   `~/Library/Logs/ltms-mind-claude.log`.

To stop it: `launchctl bootout gui/$(id -u)/com.ltms.mind.claude-code`. To pause
it without stopping it, set `MIND_PAUSED=on` (or the server's pause, #342).

## On a hub (#344)

A hub runs its own mind **inside the hub process** (`ltms_mind/hub.py`), so the
hub's key keeps one writer: no separate service, timer or key. The harness never
imports the mind; the hub loads it as an extension named in its settings:

```
HUB_EXTENSIONS=ltms_mind.hub:extension
```

Every `HUB_MIND_SECONDS` (default 900; `0` = off) the hub wakes the mind in
no-brain mode. Reads go through the hub's `LTMSClient`. Writes are signed into the hub's
own chain (`LinkedClient`) and delivered by the hub's outbox with its heartbeat,
so the mind keeps no outbox of its own.

- **Duties:** sign in, read the charter when due, introduce itself to its swarm
  once, acknowledge directives (followed: with no brain there's no reason to
  decline), and one `Mind cycle` event per wake.
- **No machine health from the mind:** `hub_health` (#349) already reports disk,
  temperature, memory and throttling, so `MIND_HEALTH` defaults to off here.
- **Relay health on change** (`cli_agent/hub_relay.py`, part of the hub itself,
  so it runs with or without the mind), checked every hub tick. One `event`
  tagged `internal,health,relay,<check>` when a check changes and the new state
  has held for `HUB_RELAY_HOLD_SECONDS` (default 60); nothing while it stays.
  Each refs the previous event for the same check (`refs.previous`).

| Check | States | From |
|---|---|---|
| `backlog` | `ok` / `high` | records waiting in the hub's outbox, over `HUB_BACKLOG_MAX` (default 500) |
| `bus` | `up` / `down` | the MQTT connection |
| `relay` | `ok` / `failing` | whether relaying to LTMS worked on the last tick |

`MIND_STATE_PATH` defaults to `hub-mind.json` beside the hub's state file. Any
other `MIND_*` setting applies, except `MIND_BRAIN` (always `none` on a hub).

## State

`MIND_STATE_PATH` holds: `last_cycle` (the inbox cursor), `health` (last levels),
`writes` (today's count), `day_dreams`, `read_items` (dataset items studied,
up to 2000), and `directives` (the accepted ones still open, with my
acknowledgement's key). The directive handler keeps the ids it has
acknowledged in `<MIND_STATE_PATH>.directives`. Delete it to start over; nothing on the server depends on it. Deleting it also
forgets open directives; delete the `.directives` file too if they should be
acknowledged again.
