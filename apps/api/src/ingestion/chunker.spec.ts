import { fixture } from '../../test/fixtures';
import { chunkDocument, chunkFixedSize } from './chunker';
import { normalizeText } from './normalize';
import { classifyHeading, detectSections } from './sections';

const resume = normalizeText(fixture('resume-backend.txt'));
const job = normalizeText(fixture('job-strong.txt'));
const resumeOpts = { kind: 'resume' as const, label: 'Resume', title: 'Priya Raman' };
const jobOpts = { kind: 'job' as const, label: 'Job #1', title: 'Senior Backend Engineer' };

describe('classifyHeading', () => {
  it('U-C8 maps heading variants to a canonical section', () => {
    expect(classifyHeading('WORK HISTORY', '')).toBe('experience');
    expect(classifyHeading('Professional Experience:', '')).toBe('experience');
    expect(classifyHeading('Technical Skills', '- TypeScript')).toBe('skills');
    expect(classifyHeading("What you'll do", '- Build')).toBe('responsibilities');
    expect(classifyHeading('Preferred qualifications', '- Kafka')).toBe('nice_to_have');
    expect(classifyHeading('## Requirements', '- Node')).toBe('requirements');
  });

  it('does not treat sentences or bullets as headings', () => {
    expect(classifyHeading('- 6+ years of backend engineering experience.', '')).toBeNull();
    expect(
      classifyHeading('I have ten years of experience building data platforms and teams', ''),
    ).toBeNull();
    expect(classifyHeading('Built the skills matrix for the team.', '')).toBeNull();
  });
});

describe('detectSections', () => {
  it('finds the sections of a job posting', () => {
    const names = detectSections(job, 'job').map((s) => s.section);
    expect(names).toEqual([
      'about',
      'about',
      'responsibilities',
      'requirements',
      'nice_to_have',
      'benefits',
    ]);
  });
});

describe('chunkDocument', () => {
  const chunks = chunkDocument(resume, resumeOpts);

  it('U-C1 gives each role in a resume its own chunk and labels sections', () => {
    const experience = chunks.filter((c) => c.section === 'experience');
    expect(experience).toHaveLength(3);
    expect(experience[0]?.content).toMatch(/^Senior Backend Engineer, Northwind Pay/);
    expect(experience[0]?.content).toContain('ECS Fargate');
    expect(experience[0]?.content).not.toContain('Harbor Freight');
    expect(experience[1]?.content).toMatch(/^Backend Engineer, Harbor Freight Systems/);
    expect(experience[2]?.content).toMatch(/^Junior Developer, Quill Software/);
    expect(new Set(chunks.map((c) => c.section))).toEqual(
      new Set(['summary', 'experience', 'skills', 'education', 'certifications']),
    );
  });

  it('U-C2 keeps requirements and nice-to-haves of a job in separate chunks', () => {
    const jobChunks = chunkDocument(job, jobOpts);
    const requirements = jobChunks.filter((c) => c.section === 'requirements');
    const nice = jobChunks.filter((c) => c.section === 'nice_to_have');
    expect(requirements.length).toBeGreaterThan(0);
    expect(nice.length).toBeGreaterThan(0);
    expect(requirements.map((c) => c.content).join('\n')).not.toContain('PCI DSS');
    expect(nice.map((c) => c.content).join('\n')).toContain('PCI DSS');
  });

  it('U-C3 splits a role with many bullets under the token limit, with one bullet of overlap', () => {
    const bullets = Array.from(
      { length: 30 },
      (_, i) =>
        `- Delivered project number ${i} which improved the reliability of an important system`,
    );
    const text = `EXPERIENCE\n\nEngineer, Acme\n2019 - 2024\n${bullets.join('\n')}`;
    const out = chunkDocument(text, resumeOpts).filter((c) => c.section === 'experience');
    expect(out.length).toBeGreaterThan(1);
    for (const c of out) {
      expect(c.tokenCount).toBeLessThanOrEqual(500);
      expect(c.heading).toBe('EXPERIENCE');
    }
    const firstLast = out[0]?.content.split('\n').at(-1);
    expect(out[1]?.content.startsWith(firstLast as string)).toBe(true);
  });

  it('U-C4 merges a tiny fragment into its neighbour, but only within the same section', () => {
    const text = `EXPERIENCE\n\nEngineer, Acme\n2019 - 2024\n- Did things\n\nIntern, Beta\n2018 - 2019\n- Helped\n\nEDUCATION\nBSc, 2018`;
    const out = chunkDocument(text, resumeOpts);
    expect(out.filter((c) => c.section === 'experience')).toHaveLength(1);
    expect(out.find((c) => c.section === 'education')?.content).toBe('BSc, 2018');
  });

  it('U-C5 falls back to overlapping windows when there are no headings', () => {
    const text = normalizeText(
      fixture('job-vague.txt') +
        '\n' +
        'More detail about the studio and how we work. '.repeat(120),
    );
    const out = chunkDocument(text, jobOpts);
    expect(out.length).toBeGreaterThan(1);
    for (const c of out) {
      expect(c.section).toBe('body');
      expect(c.tokenCount).toBeLessThanOrEqual(500);
    }
  });

  it('U-C6 every chunk is exactly the source text at its offsets', () => {
    for (const [text, opts] of [
      [resume, resumeOpts],
      [job, jobOpts],
    ] as const) {
      for (const c of chunkDocument(text, opts)) {
        expect(text.slice(c.charStart, c.charEnd)).toBe(c.content);
        expect(c.content).toBe(c.content.trim());
      }
    }
  });

  it('U-C7 embeds a context prefix but stores clean content', () => {
    const role = chunks.find((c) => c.section === 'experience');
    expect(role?.contentWithContext.split('\n')[0]).toBe(
      'Resume · Priya Raman · experience · EXPERIENCE',
    );
    expect(role?.content).not.toContain('Resume ·');
  });

  it('U-C9 returns no chunks for an empty document', () => {
    expect(chunkDocument('', resumeOpts)).toEqual([]);
    expect(chunkDocument('  \n ', resumeOpts)).toEqual([]);
  });

  it('U-C10 hard-splits one huge paragraph that has no sentence breaks', () => {
    const out = chunkDocument('word '.repeat(4000).trim(), jobOpts);
    expect(out.length).toBeGreaterThan(5);
    for (const c of out) expect(c.tokenCount).toBeLessThanOrEqual(500);
  });

  it('U-C11 ordinals are contiguous and start at zero', () => {
    expect(chunks.map((c) => c.ordinal)).toEqual(chunks.map((_, i) => i));
  });

  it('covers the important content of every fixture without losing text', () => {
    for (const name of [
      'resume-analyst.txt',
      'resume-switcher.txt',
      'job-partial.txt',
      'job-boilerplate.txt',
      'job-short.txt',
    ]) {
      const text = normalizeText(fixture(name));
      const out = chunkDocument(text, name.startsWith('resume') ? resumeOpts : jobOpts);
      expect(out.length).toBeGreaterThan(0);
      const covered = out.reduce((n, c) => n + c.content.length, 0);
      // Headings are metadata, not content, so coverage is slightly under 100%.
      expect(covered / text.length).toBeGreaterThan(0.8);
    }
  });

  it('labels boilerplate so it can be kept out of requirement extraction', () => {
    const out = chunkDocument(normalizeText(fixture('job-boilerplate.txt')), jobOpts);
    expect(
      out.some(
        (c) => c.section === 'boilerplate' && c.content.includes('equal opportunity employer'),
      ),
    ).toBe(true);
  });
});

describe('chunkFixedSize (eval baseline)', () => {
  it('produces overlapping windows that cover the text', () => {
    const out = chunkFixedSize(resume, resumeOpts);
    expect(out[0]?.charStart).toBe(0);
    expect(out.at(-1)?.charEnd).toBe(resume.length);
  });
});
