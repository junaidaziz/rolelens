import { contentHash, normalizeText } from './normalize';

describe('normalizeText', () => {
  it('U-N1 rejoins words hyphenated across a line break', () => {
    expect(normalizeText('built micro-\nservices at scale')).toBe('built microservices at scale');
  });

  it('U-N1 keeps real hyphenated compounds and bullets', () => {
    expect(normalizeText('full-stack\n- Item')).toBe('full-stack\n- Item');
  });

  it('U-N2 removes repeated page headers, footers and page numbers', () => {
    const page = (n: number) => `Jane Doe - Resume\nReal content ${n}\nPage ${n} of 3`;
    const out = normalizeText([page(1), page(2), page(3)].join('\n'));
    expect(out).toBe('Real content 1\nReal content 2\nReal content 3');
  });

  it('U-N2 does not remove bullets that legitimately repeat', () => {
    const out = normalizeText('- Python\nA\n- Python\nB\n- Python');
    expect(out.match(/- Python/g)).toHaveLength(3);
  });

  it('U-N3 strips zero-width and control characters', () => {
    const hidden = 'Seni\u200Bor Eng\u200Dineer\u0000\uFEFF';
    expect(normalizeText(hidden)).toBe('Senior Engineer');
  });

  it('U-N4 preserves bullets and single blank lines, collapsing runs', () => {
    expect(normalizeText('SKILLS\n\n\n\n- A\n- B   \r\n\r\nNext')).toBe(
      'SKILLS\n\n- A\n- B\n\nNext',
    );
  });

  it('U-N5 returns an empty string for empty or whitespace input', () => {
    expect(normalizeText('')).toBe('');
    expect(normalizeText('  \n\t\n ')).toBe('');
  });

  it('applies NFKC so ligatures and full-width characters are searchable', () => {
    expect(normalizeText('ﬁnance ＡＷＳ')).toBe('finance AWS');
  });
});

describe('contentHash', () => {
  it('U-N6 is identical for the same content with different whitespace or case', () => {
    expect(contentHash('Senior  Engineer\n\nAcme')).toBe(contentHash('senior engineer acme'));
  });

  it('differs for different content', () => {
    expect(contentHash('a')).not.toBe(contentHash('b'));
  });
});
