// Small load test with no dependencies. Run the API in demo mode with the rate
// limits raised, then: node scripts/load-test.mjs [users] [questionsPerUser]
//
//   LLM_PROVIDER=fake EMBEDDING_PROVIDER=fake RATE_LIMIT_PER_MIN=100000 \
//   RATE_LIMIT_CHAT_PER_MIN=100000 RATE_LIMIT_UPLOAD_PER_MIN=100000 pnpm --filter @rolelens/api start
//
// Demo mode removes the model from the picture on purpose: this measures our
// own code and Postgres (ingestion queue, retrieval SQL, streaming), which is
// the part we can make faster. Real answers are bounded by the model instead.
const BASE = process.env.API_URL ?? 'http://localhost:4000/api/v1';
const USERS = Number(process.argv[2] ?? 20);
const QUESTIONS = Number(process.argv[3] ?? 5);
const ASK = [
  'What skills am I missing for Job #1?',
  'How does my experience align with Job #2?',
  'Which job is the best fit and why?',
  'What should I prepare for an interview for Job #1?',
  'Compare Job #1 and Job #2 for me.',
];

const samples = { ingest: [], firstByte: [], answer: [], read: [] };
let errors = 0;

async function json(path, init) {
  const res = await fetch(`${BASE}${path}`, init);
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path} -> ${res.status}`);
  return res.status === 204 ? null : res.json();
}

async function user() {
  const ws = await json('/workspaces', { method: 'POST' });
  let t = performance.now();
  await json(`/workspaces/${ws.id}/documents/samples`, { method: 'POST' });
  for (;;) {
    const docs = await json(`/workspaces/${ws.id}/documents`);
    if (docs.every((d) => d.status === 'ready' || d.status === 'failed')) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  samples.ingest.push(performance.now() - t);

  for (let i = 0; i < QUESTIONS; i++) {
    t = performance.now();
    const res = await fetch(
      `${BASE}/workspaces/${ws.id}/conversations/${ws.conversation_id}/messages`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: ASK[i % ASK.length] }),
      },
    );
    if (!res.ok) {
      errors += 1;
      continue;
    }
    const reader = res.body.getReader();
    let first = true;
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (first) samples.firstByte.push(performance.now() - t);
      first = false;
      text += Buffer.from(value).toString();
    }
    if (!text.includes('"status":"complete"')) errors += 1;
    samples.answer.push(performance.now() - t);

    t = performance.now();
    await json(`/workspaces/${ws.id}/fit-reports`);
    samples.read.push(performance.now() - t);
  }
  await json(`/workspaces/${ws.id}`, { method: 'DELETE' });
}

const q = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]) : 0;
};

const started = performance.now();
const results = await Promise.allSettled(Array.from({ length: USERS }, user));
errors += results.filter((r) => r.status === 'rejected').length;
for (const r of results) if (r.status === 'rejected') console.error(String(r.reason));
const seconds = (performance.now() - started) / 1000;

console.log(
  `${USERS} concurrent users, ${QUESTIONS} questions each, ${seconds.toFixed(1)} s wall clock`,
);
console.log('| Step | Count | p50 ms | p95 ms | max ms |');
console.log('|---|---|---|---|---|');
for (const [name, xs] of Object.entries({
  'Ingest 4 documents (upload to ready)': samples.ingest,
  'Chat: first byte': samples.firstByte,
  'Chat: full answer': samples.answer,
  'Read fit reports': samples.read,
})) {
  console.log(`| ${name} | ${xs.length} | ${q(xs, 0.5)} | ${q(xs, 0.95)} | ${q(xs, 1)} |`);
}
console.log(
  `Errors: ${errors}. Answers per second: ${(samples.answer.length / seconds).toFixed(1)}`,
);
process.exit(errors ? 1 : 0);
