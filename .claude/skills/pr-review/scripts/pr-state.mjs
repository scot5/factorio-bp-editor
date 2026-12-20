#!/usr/bin/env node
// State, wait and reply helper for the pr-review skill (see ../SKILL.md).
//
//   node pr-state.mjs state [<pr>|all]          JSON: what is open on the PR(s), what to do now, what we wait for
//   node pr-state.mjs wait  [<pr>|all] [--max-minutes 120] [--interval 4]
//                                               poll until something is actionable (or nothing is left), then print state
//   node pr-state.mjs reply <pr> <commentId> <text|->     reply in a review thread (marked as handled)
//   node pr-state.mjs comment <pr> <ref> <text|->         PR comment; ref = review:<id> | comment:<id> | note
//   node pr-state.mjs request-review <pr>                 ask CodeRabbit for a review
//   node pr-state.mjs shutdown [--delay-minutes 5]        shut the PC down (refuses with uncommitted or unpushed work)
//
// No target means the PR of the current branch. Text "-" reads the body from stdin.
// Every reply posted through this script carries a hidden marker, so a later run knows which
// comments are answered even though replies post under the user's own GitHub account.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const MARKER = 'pr-review-skill'
const CR_SLOT_MINUTES = 60 // CodeRabbit: one included review per hour
const CR_STALL_MINUTES = 45 // a request with no review, no limit notice and no running check after this is lost
const BODY_LIMIT = 8000
const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'])

// ---------- gh helpers ----------

function gh(args, input) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe']
  })
}
const ghJson = (args, input) => JSON.parse(gh(args, input))

const REPO =
  process.env.PR_REVIEW_REPO ||
  gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim()
const [OWNER, NAME] = REPO.split('/')
const SONAR_KEY = process.env.PR_REVIEW_SONAR_KEY || `${OWNER}_${NAME}`

let viewerLogin
const viewer = () => (viewerLogin ??= gh(['api', 'user', '--jq', '.login']).trim())

// ---------- text helpers ----------

const isCodeRabbit = (login) => /^coderabbitai/i.test(login ?? '')
const isBot = (login) =>
  /\[bot\]$/.test(login ?? '') ||
  isCodeRabbit(login) ||
  /^(sonarqubecloud|github-actions)/i.test(login ?? '')
const hasMarker = (body, ref) =>
  (body ?? '').includes(ref ? `<!-- ${MARKER} ${ref} -->` : `<!-- ${MARKER}`)
// Replies written before the marker existed started with "Fixed in <sha>".
const isAgentText = (body) =>
  hasMarker(body) || /^Fixed in [0-9a-f]{7,40}\b/i.test((body ?? '').trim())
const isReviewRequest = (body) => /@coderabbit(ai)?\s+(full\s+)?review\b/i.test(body ?? '')
const isLimitNotice = (body) => /review limit reached|rate limit exceeded/i.test(body ?? '')
// CodeRabbit puts some findings only in the review body (architecture findings, outside-diff and nitpick sections).
const crBodyHasFindings = (body) =>
  /Architecture Findings|Outside diff range|Nitpick comments|Additional comments|Duplicate comments|^#### (?!Inline Comments)/im.test(
    body ?? ''
  )

function clean(body) {
  let s = (body ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<picture>[\s\S]*?<\/picture>/g, '')
    .replace(/<img[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (s.length > BODY_LIMIT)
    s = s.slice(0, BODY_LIMIT) + `\n…[truncated, ${s.length} chars: read the full body with gh api]`
  return s
}

const minutes = (ms) => Math.round(ms / 60000)
const iso = (ms) => new Date(ms).toISOString()

// "Next included review available in 1 hour and 5 minutes." / "Please wait **12 minutes and 30 seconds**"
function parseWait(body) {
  const m = /(?:available in|wait)\s*\**\s*([^.*\n]+)/i.exec(body ?? '')
  if (!m) return CR_SLOT_MINUTES * 60000
  let ms = 0
  for (const [, n, unit] of m[1].matchAll(/(\d+)\s*(hour|minute|second)/gi)) {
    ms += Number(n) * { hour: 3600000, minute: 60000, second: 1000 }[unit.toLowerCase()]
  }
  return ms || CR_SLOT_MINUTES * 60000
}

// ---------- fetching ----------

const PR_QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){
  number title url isDraft state headRefName baseRefName headRefOid author{login}
  reviewThreads(first:100){nodes{id isResolved isOutdated path line originalLine
    comments(first:100){nodes{databaseId author{login} body createdAt url}}}}
  reviews(last:100){nodes{databaseId author{login} body state submittedAt url commit{oid}}}
  comments(last:100){nodes{databaseId author{login} body createdAt updatedAt url}}
}}}`

function fetchPr(n) {
  const data = ghJson([
    'api',
    'graphql',
    '-f',
    `query=${PR_QUERY}`,
    '-f',
    `owner=${OWNER}`,
    '-f',
    `name=${NAME}`,
    '-F',
    `n=${n}`
  ])
  return data.data.repository.pullRequest
}

function checkRuns(sha) {
  return ghJson(['api', `repos/${REPO}/commits/${sha}/check-runs?per_page=100`]).check_runs ?? []
}

async function sonarIssues(n) {
  const url = `https://sonarcloud.io/api/issues/search?componentKeys=${SONAR_KEY}&pullRequest=${n}&resolved=false&ps=100`
  const res = await fetch(url)
  if (!res.ok) return { error: `SonarCloud HTTP ${res.status}` }
  const j = await res.json()
  return {
    total: j.total,
    issues: (j.issues ?? []).map((i) => ({
      key: i.key,
      rule: i.rule,
      severity: i.severity,
      type: i.type,
      message: i.message,
      file: (i.component ?? '').split(':').slice(1).join(':'),
      line: i.line
    }))
  }
}

// ---------- analysis ----------

function coderabbitState(pr, runs, now) {
  const reviews = pr.reviews.nodes.filter((r) => isCodeRabbit(r.author?.login) && r.submittedAt)
  const comments = pr.comments.nodes
  // CodeRabbit's own notices quote the command ("invoke the `@coderabbitai review` command"): only humans request.
  const requests = comments
    .filter((c) => !isBot(c.author?.login) && isReviewRequest(c.body))
    .map((c) => Date.parse(c.createdAt))
  const lastRequest = requests.length ? Math.max(...requests) : null
  const limits = comments
    .filter((c) => isCodeRabbit(c.author?.login) && isLimitNotice(c.body))
    .map((c) => ({
      at: Date.parse(c.updatedAt),
      availableAt: Date.parse(c.updatedAt) + parseWait(c.body)
    }))
  const lastReview = reviews.length
    ? Math.max(...reviews.map((r) => Date.parse(r.submittedAt)))
    : null
  const crRun = runs.find((r) => /coderabbit/i.test(r.app?.slug ?? r.name))
  const running = crRun && crRun.status !== 'completed'

  // Slot accounting for the whole repository: a finished review uses the hour that follows it.
  const usedAt = lastReview
  const limitAvailableAt = limits.length ? Math.max(...limits.map((l) => l.availableAt)) : null

  let state
  let availableAt
  if (reviews.length) state = 'reviewed'
  else if (lastRequest == null) state = 'not-requested'
  else {
    const limit = limits.filter((l) => l.at >= lastRequest).sort((a, b) => b.at - a.at)[0]
    if (limit) {
      state = 'rate-limited'
      availableAt = limit.availableAt
    } else if (running || now - lastRequest < CR_STALL_MINUTES * 60000) state = 'in-progress'
    else state = 'stalled'
  }
  return {
    state,
    lastRequestAt: lastRequest && iso(lastRequest),
    lastReviewAt: lastReview && iso(lastReview),
    availableAt: availableAt && iso(availableAt),
    _usedAt: usedAt,
    _limitAvailableAt: limitAvailableAt,
    _inProgress: state === 'in-progress'
  }
}

function pendingThreads(pr, me) {
  const out = []
  for (const t of pr.reviewThreads.nodes) {
    if (t.isResolved) continue
    const cs = t.comments.nodes
    if (!cs.length) continue
    let lastAgent = -1
    cs.forEach((c, i) => {
      if (c.author?.login === me && isAgentText(c.body)) lastAgent = i
    })
    // After our reply, only a human follow-up reopens the thread (bot acknowledgements do not).
    const pending = lastAgent < 0 || cs.slice(lastAgent + 1).some((c) => !isBot(c.author?.login))
    if (!pending) continue
    out.push({
      threadId: t.id,
      replyToCommentId: cs[0].databaseId,
      path: t.path,
      line: t.line ?? t.originalLine,
      isOutdated: t.isOutdated,
      url: cs[0].url,
      comments: cs.map((c) => ({
        id: c.databaseId,
        author: c.author?.login,
        at: c.createdAt,
        body: clean(c.body)
      }))
    })
  }
  return out
}

function pendingReviewBodies(pr, me) {
  const answered = (id) => pr.comments.nodes.some((c) => hasMarker(c.body, `review:${id}`))
  return pr.reviews.nodes
    .filter((r) => {
      const login = r.author?.login
      if (!r.body?.trim() || answered(r.databaseId) || isAgentText(r.body)) return false
      if (isCodeRabbit(login)) return crBodyHasFindings(r.body)
      return login === me
    })
    .map((r) => ({
      reviewId: r.databaseId,
      author: r.author?.login,
      at: r.submittedAt,
      commit: r.commit?.oid?.slice(0, 7),
      url: r.url,
      body: clean(r.body)
    }))
}

function pendingUserComments(pr, me) {
  const answered = (id) => pr.comments.nodes.some((c) => hasMarker(c.body, `comment:${id}`))
  return pr.comments.nodes
    .filter(
      (c) =>
        c.author?.login === me &&
        !isAgentText(c.body) &&
        !isReviewRequest(c.body) &&
        !answered(c.databaseId)
    )
    .map((c) => ({ commentId: c.databaseId, at: c.createdAt, url: c.url, body: clean(c.body) }))
}

async function analyse(n, now) {
  const me = viewer()
  const pr = fetchPr(n)
  const runs = checkRuns(pr.headRefOid)
  const sonarRun = runs.find((r) => /sonar/i.test(r.app?.slug ?? r.name))
  const ciRuns = runs.filter((r) => r !== sonarRun && !/coderabbit/i.test(r.app?.slug ?? r.name))
  const ci = {
    pending: ciRuns.filter((r) => r.status !== 'completed').map((r) => r.name),
    failed: ciRuns
      .filter((r) => FAILED.has(r.conclusion))
      .map((r) => ({ name: r.name, url: r.html_url }))
  }

  let sonar
  if (!sonarRun) sonar = { state: ci.pending.length ? 'pending' : 'missing' }
  else if (sonarRun.status !== 'completed') sonar = { state: 'pending' }
  else sonar = { state: 'done', ...(await sonarIssues(n)) }

  const result = {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state,
    isDraft: pr.isDraft,
    author: pr.author?.login,
    branch: pr.headRefName,
    base: pr.baseRefName,
    headSha: pr.headRefOid,
    threads: pendingThreads(pr, me),
    reviewBodies: pendingReviewBodies(pr, me),
    userComments: pendingUserComments(pr, me),
    sonar,
    ci,
    coderabbit: coderabbitState(pr, runs, now)
  }
  return result
}

function decide(prs, slot, now) {
  // CodeRabbit: at most one request per free slot, oldest PR first.
  const wantsReview = (p) =>
    p.state === 'OPEN' &&
    (['not-requested', 'stalled'].includes(p.coderabbit.state) ||
      (p.coderabbit.state === 'rate-limited' && Date.parse(p.coderabbit.availableAt) <= now))
  let granted = !slot.canRequestNow
  for (const p of [...prs].sort((a, b) => a.number - b.number)) {
    p.actions = []
    p.waitingOn = []
    if (p.threads.length) p.actions.push('review-threads')
    if (p.reviewBodies.length) p.actions.push('review-bodies')
    if (p.userComments.length) p.actions.push('user-comments')
    if (p.sonar.state === 'done' && p.sonar.total > 0) p.actions.push('sonar')
    if (p.sonar.state === 'done' && p.sonar.error) p.waitingOn.push('sonar-api')
    if (p.ci.failed.length && !p.ci.pending.length) p.actions.push('ci-failed')
    if (p.ci.pending.length) p.waitingOn.push('ci')
    if (p.sonar.state === 'pending') p.waitingOn.push('sonar')
    if (p.coderabbit.state === 'in-progress') p.waitingOn.push('coderabbit-review')
    if (wantsReview(p)) {
      if (!granted) {
        p.actions.push('request-coderabbit')
        granted = true
      } else p.waitingOn.push('coderabbit-slot')
    }
  }
}

async function collect(target) {
  const now = Date.now()
  const me = viewer()
  let numbers
  if (target === 'all') {
    numbers = ghJson([
      'pr',
      'list',
      '--state',
      'open',
      '--author',
      me,
      '--limit',
      '100',
      '--json',
      'number'
    ]).map((p) => p.number)
  } else if (target) {
    numbers = [Number(target)]
  } else {
    numbers = [ghJson(['pr', 'view', '--json', 'number']).number]
  }

  const prs = []
  for (const n of numbers) prs.push(await analyse(n, now))

  // Slot accounting also looks at PRs closed in the last two hours: their reviews count against the limit.
  const recent = ghJson([
    'pr',
    'list',
    '--state',
    'closed',
    '--limit',
    '20',
    '--json',
    'number,closedAt'
  ])
    .filter(
      (p) => p.closedAt && now - Date.parse(p.closedAt) < 2 * 3600000 && !numbers.includes(p.number)
    )
    .map((p) => coderabbitState(fetchPr(p.number), [], now))
  const all = [...prs.map((p) => p.coderabbit), ...recent]
  // A single-PR target still has to respect reviews running on other open PRs.
  if (target && target !== 'all') {
    for (const p of ghJson([
      'pr',
      'list',
      '--state',
      'open',
      '--limit',
      '100',
      '--json',
      'number'
    ])) {
      if (numbers.includes(p.number)) continue
      const other = fetchPr(p.number)
      all.push(coderabbitState(other, checkRuns(other.headRefOid), now))
    }
  }
  const used = all.map((c) => c._usedAt).filter(Boolean)
  const limits = all.map((c) => c._limitAvailableAt).filter(Boolean)
  const nextSlot = Math.max(
    used.length ? Math.max(...used) + CR_SLOT_MINUTES * 60000 : 0,
    limits.length ? Math.max(...limits) : 0
  )
  const inProgress = all.some((c) => c._inProgress)
  const slot = {
    canRequestNow: !inProgress && now >= nextSlot,
    nextSlotAt: nextSlot ? iso(nextSlot) : null,
    reviewInProgress: inProgress
  }
  for (const p of prs)
    for (const k of Object.keys(p.coderabbit)) if (k.startsWith('_')) delete p.coderabbit[k]

  decide(prs, slot, now)
  const actionable = prs.filter((p) => p.actions.length).map((p) => p.number)
  const waiting = prs.filter((p) => !p.actions.length && p.waitingOn.length).map((p) => p.number)
  const shown = target === 'all' ? prs.filter((p) => p.actions.length || p.waitingOn.length) : prs
  const idle = prs.filter((p) => !shown.includes(p)).map((p) => p.number)
  const next = actionable.length ? 'act' : waiting.length ? 'wait' : 'done'
  return {
    now: iso(now),
    repo: REPO,
    viewer: me,
    next,
    actionable,
    waiting,
    idle,
    coderabbit: slot,
    prs: shown
  }
}

// ---------- commands ----------

function readText(arg) {
  const text = arg === '-' || arg == null ? readFileSync(0, 'utf8') : arg
  if (!text.trim()) throw new Error('empty text')
  return text.trim()
}

function post(path, body) {
  return ghJson(['api', '-X', 'POST', path, '--input', '-'], JSON.stringify({ body }))
}

function option(args, name, def) {
  const i = args.indexOf(name)
  if (i < 0) return def
  const [, v] = args.splice(i, 2)
  return Number(v)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const [cmd = 'state', ...rest] = process.argv.slice(2)
  switch (cmd) {
    case 'state': {
      console.log(JSON.stringify(await collect(rest[0]), null, 2))
      break
    }
    case 'wait': {
      const maxMinutes = option(rest, '--max-minutes', 120)
      const interval = option(rest, '--interval', 4) * 60000
      const deadline = Date.now() + maxMinutes * 60000
      for (;;) {
        let s
        try {
          s = await collect(rest[0])
        } catch (e) {
          console.error(`[${iso(Date.now())}] poll failed: ${e.message.split('\n')[0]}`)
          if (Date.now() >= deadline) throw e
          await sleep(interval)
          continue
        }
        if (s.next !== 'wait' || Date.now() >= deadline) {
          if (s.next === 'wait') s.timedOut = true
          console.log(JSON.stringify(s, null, 2))
          return
        }
        const why = s.prs
          .filter((p) => p.waitingOn.length)
          .map((p) => `#${p.number}: ${p.waitingOn.join(', ')}`)
          .join('; ')
        let delay = interval
        // Waiting only for a CodeRabbit slot: sleep until it frees up (still polling so new comments are not missed).
        if (s.coderabbit.nextSlotAt) {
          const untilSlot = Date.parse(s.coderabbit.nextSlotAt) - Date.now() + 30000
          if (untilSlot > 0) delay = Math.min(interval, untilSlot)
        }
        delay = Math.max(30000, Math.min(delay, deadline - Date.now()))
        console.error(
          `[${iso(Date.now())}] waiting (${why}); next slot ${s.coderabbit.nextSlotAt ?? 'free'}; poll in ${minutes(delay)} min`
        )
        await sleep(delay)
      }
    }
    case 'reply': {
      const [pr, commentId, text] = rest
      const r = post(
        `repos/${REPO}/pulls/${pr}/comments/${commentId}/replies`,
        `${readText(text)}\n\n<!-- ${MARKER} -->`
      )
      console.log(r.html_url)
      break
    }
    case 'comment': {
      const [pr, ref, text] = rest
      if (!/^(review:\d+|comment:\d+|note)$/.test(ref ?? ''))
        throw new Error('ref must be review:<id>, comment:<id> or note')
      const r = post(
        `repos/${REPO}/issues/${pr}/comments`,
        `${readText(text)}\n\n<!-- ${MARKER} ${ref} -->`
      )
      console.log(r.html_url)
      break
    }
    case 'request-review': {
      const r = post(`repos/${REPO}/issues/${rest[0]}/comments`, '@coderabbitai review')
      console.log(r.html_url)
      break
    }
    case 'shutdown': {
      // Only for the skill's "shutdown" argument, once the queued work is done.
      const delayMinutes = option(rest, '--delay-minutes', 5)
      const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim()
      if (git('status', '--porcelain')) throw new Error('working tree not clean: not shutting down')
      let ahead = '0'
      try {
        ahead = git('rev-list', '--count', '@{u}..HEAD')
      } catch {
        // detached or no upstream: nothing to compare
      }
      if (ahead !== '0') throw new Error(`${ahead} unpushed commit(s) on HEAD: not shutting down`)
      const seconds = String(Math.max(60, Math.round(delayMinutes * 60)))
      const note = 'pr-review finished its queued work.'
      if (process.platform === 'win32') {
        execFileSync('shutdown', ['/s', '/t', seconds, '/c', `${note} Cancel with: shutdown /a`])
        console.log(`Shutdown in ${seconds}s. Cancel with: shutdown /a`)
      } else {
        execFileSync('shutdown', ['-h', `+${Math.ceil(Number(seconds) / 60)}`, note])
        console.log(`Shutdown in ${Math.ceil(Number(seconds) / 60)} min. Cancel with: shutdown -c`)
      }
      break
    }
    default:
      throw new Error(`unknown command ${cmd}`)
  }
}

main().catch((e) => {
  console.error(e.stderr?.toString() || e.message)
  process.exit(1)
})
