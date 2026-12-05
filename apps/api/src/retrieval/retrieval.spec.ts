import { fuse, reciprocalRankFusion } from './rrf';
import { type Candidate, selectChunks } from './select';
import { buildTsQuery } from './tsquery';

describe('reciprocalRankFusion', () => {
  it('U-R1 ranks an item found by both searches above items found by one', () => {
    const order = fuse([
      ['a', 'both', 'c'],
      ['d', 'both', 'e'],
    ]).map((r) => r.id);
    expect(order[0]).toBe('both');
  });

  it('U-R2 returns the other list unchanged when one list is empty', () => {
    expect(fuse([['a', 'b', 'c'], []]).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('U-R3 returns nothing when every list is empty', () => {
    expect(fuse([[], []])).toEqual([]);
    expect(fuse([])).toEqual([]);
  });

  it('U-R4 breaks ties deterministically by first-seen order', () => {
    const run = () => fuse([['a'], ['b'], ['c']]).map((r) => r.id);
    expect(run()).toEqual(['a', 'b', 'c']);
    expect(run()).toEqual(run());
  });

  it('computes 1 / (k + rank)', () => {
    const scores = reciprocalRankFusion([['a', 'b'], ['b']], 60);
    expect(scores.get('a')).toBeCloseTo(1 / 61);
    expect(scores.get('b')).toBeCloseTo(1 / 62 + 1 / 61);
  });
});

const candidate = (
  id: string,
  documentId: string,
  rrfScore: number,
  extra: Partial<Candidate> = {},
): Candidate => ({
  id,
  documentId,
  documentOrder: Number(documentId.replace(/\D/g, '')) || 0,
  ordinal: Number(id.replace(/\D/g, '')) || 0,
  rrfScore,
  similarity: 0.6,
  keywordRank: null,
  rerankScore: null,
  ...extra,
});

describe('selectChunks', () => {
  const options = { finalTopK: 4, balance: false, minSimilarity: 0.25 };

  it('takes the global top-k when not balancing', () => {
    const out = selectChunks(
      [1, 2, 3, 4, 5, 6].map((n) => candidate(`c${n}`, 'd1', 1 / n)),
      options,
    );
    expect(out.map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('U-R5 gives every document a share when balancing, so none is starved', () => {
    const strong = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => candidate(`a${n}`, 'd1', 1 - n / 100));
    const weak = [1, 2].map((n) => candidate(`b${n}`, 'd2', 0.1 - n / 100));
    const weaker = [1, 2].map((n) => candidate(`c${n}`, 'd3', 0.05 - n / 100));
    const out = selectChunks([...strong, ...weak, ...weaker], {
      ...options,
      finalTopK: 6,
      balance: true,
    });
    const perDoc = (d: string) => out.filter((c) => c.documentId === d).length;
    expect(perDoc('d2')).toBe(2);
    expect(perDoc('d3')).toBe(2);
    expect(perDoc('d1')).toBe(2);
    // Without balancing the strong document takes everything.
    const unbalanced = selectChunks([...strong, ...weak, ...weaker], { ...options, finalTopK: 6 });
    expect(new Set(unbalanced.map((c) => c.documentId))).toEqual(new Set(['d1']));
  });

  it('U-R5b gives the priority document (the resume) a larger share without shrinking the others', () => {
    // Five documents share the budget: an even split would leave the resume two passages.
    const resume = [1, 2, 3, 4, 5, 6, 7].map((n) => candidate(`r${n}`, 'd0', 0.5 - n / 100));
    const jobs = [1, 2, 3, 4].flatMap((d) =>
      [1, 2, 3].map((n) => candidate(`j${d}${n}`, `d${d}`, 0.9 - n / 100)),
    );
    const base = { ...options, finalTopK: 8, balance: true };
    const perDoc = (out: Candidate[], d: string) => out.filter((c) => c.documentId === d).length;

    const even = selectChunks([...resume, ...jobs], base);
    expect(perDoc(even, 'd0')).toBe(2);

    const out = selectChunks([...resume, ...jobs], {
      ...base,
      priority: { documentId: 'd0', quota: 6 },
    });
    expect(perDoc(out, 'd0')).toBe(6);
    for (const d of ['d1', 'd2', 'd3', 'd4']) expect(perDoc(out, d)).toBe(2);
  });

  it('U-R6 drops weak vector-only matches but keeps keyword matches', () => {
    const out = selectChunks(
      [
        candidate('c1', 'd1', 0.9, { similarity: 0.1 }),
        candidate('c2', 'd1', 0.8, { similarity: 0.1, keywordRank: 3 }),
        candidate('c3', 'd1', 0.7, { similarity: 0.4 }),
      ],
      options,
    );
    expect(out.map((c) => c.id)).toEqual(['c2', 'c3']);
  });

  it('U-R6 returns nothing when nothing clears the floor', () => {
    expect(selectChunks([candidate('c1', 'd1', 0.9, { similarity: 0.05 })], options)).toEqual([]);
  });

  it('U-R7 orders the result by document, then by position in the document', () => {
    const out = selectChunks(
      [
        candidate('c9', 'd2', 0.9),
        candidate('c2', 'd1', 0.5),
        candidate('c1', 'd2', 0.4),
        candidate('c7', 'd1', 0.8),
      ],
      options,
    );
    expect(out.map((c) => `${c.documentId}:${c.id}`)).toEqual(['d1:c2', 'd1:c7', 'd2:c1', 'd2:c9']);
  });

  it('prefers the rerank score when one is present', () => {
    const out = selectChunks(
      [
        candidate('c1', 'd1', 0.9, { rerankScore: 0.1 }),
        candidate('c2', 'd1', 0.1, { rerankScore: 0.9 }),
      ],
      { ...options, finalTopK: 1 },
    );
    expect(out.map((c) => c.id)).toEqual(['c2']);
  });
});

describe('buildTsQuery', () => {
  it('ORs the meaningful words of a question', () => {
    expect(buildTsQuery('What skills am I missing for the Terraform role?')).toBe(
      'skills | missing | terraform',
    );
  });

  it('only ever emits safe tokens', () => {
    expect(buildTsQuery("C++ & Node.js!! ' ; DROP TABLE chunks --")).toBe(
      'node | js | drop | table | chunks',
    );
  });

  it('returns null when there is nothing to search for', () => {
    expect(buildTsQuery('what is the')).toBeNull();
    expect(buildTsQuery('')).toBeNull();
  });
});
